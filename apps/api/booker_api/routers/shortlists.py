"""Shared shortlists + compare (E22 / W3-SHARE / W3-COMPARE)."""

from __future__ import annotations

import re
import secrets
from datetime import date as calendar_date
from datetime import datetime, time, timedelta, timezone
from typing import Annotated
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session, aliased

from booker_api.calendar import open_slots_unmasked, ranges_overlap
from booker_api.db import get_db
from booker_api.models import (
    Artist,
    ArtistTariff,
    AvailabilitySlot,
    Favorite,
    SharedShortlist,
    SharedShortlistItem,
    User,
    Venue,
    VenueHall,
    VenueTariff,
    utcnow,
)
from booker_api.publication_eligibility import target_is_public
from booker_api.review_facts import org_reputation
from booker_api.routers.catalog import _parse_rider, _rider_formats, _rider_travel_ok
from booker_api.security import audit, aware, current_user, now, require_org_writer

router = APIRouter(tags=["shortlists"])

ALLOWED_TYPES = frozenset({"artist", "venue"})
MSK = ZoneInfo("Europe/Moscow")


class ShortlistCreateIn(BaseModel):
    organization_id: str | None = None
    target_type: str
    title: str = "Подборка"
    favorite_ids: list[str] = Field(default_factory=list, min_length=1, max_length=8)
    ttl_days: int = Field(default=14, ge=1, le=90)

    @field_validator("target_type")
    @classmethod
    def validate_type(cls, value: str) -> str:
        normalized = (value or "").strip().lower()
        if normalized not in ALLOWED_TYPES:
            raise ValueError("target_type: artist|venue")
        return normalized


def _org_id(db: Session, user: User, organization_id: str | None, x_booker_org: str | None) -> str:
    org_id = (organization_id or x_booker_org or user.active_organization_id or "").strip()
    if not org_id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Нужна организация")
    require_org_writer(db, user, org_id)
    return org_id


def _snapshot(db: Session, target_type: str, target_id: str) -> tuple[str, str, str]:
    if not target_is_public(db, target_type, target_id):
        raise HTTPException(404, "Публичный профиль не найден")
    if target_type == "artist":
        row = db.get(Artist, target_id)
        if not row:
            raise HTTPException(404, "Артист не найден")
        summary = f"категория: {row.category}" if getattr(row, "category", None) else ""
        return row.name, row.city or "", summary
    row = db.get(Venue, target_id)
    if not row:
        raise HTTPException(404, "Площадка не найдена")
    halls = db.query(VenueHall).filter(VenueHall.venue_id == row.id).all()
    cap = max([h.capacity for h in halls], default=row.capacity)
    summary = f"вместимость до {cap}"
    return row.name, row.city or "", summary


def _shortlist_out(row: SharedShortlist, *, include_token: bool = False) -> dict:
    items = sorted(row.items, key=lambda i: i.sort_order)
    data = {
        "id": row.id,
        "title": row.title,
        "target_type": row.target_type,
        "organization_id": row.organization_id,
        "expires_at": row.expires_at.isoformat() if row.expires_at else None,
        "revoked_at": row.revoked_at.isoformat() if row.revoked_at else None,
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "items": [
            {
                "target_id": it.target_id,
                "name": it.name,
                "city": it.city,
                "summary": it.summary,
            }
            for it in items
        ],
        "share_path": f"/s/{row.token}",
        "active": row.revoked_at is None and aware(row.expires_at) > utcnow(),
    }
    if include_token:
        data["token"] = row.token
    return data


@router.post("/shortlists", status_code=status.HTTP_201_CREATED)
def create_shortlist(
    body: ShortlistCreateIn,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    x_booker_org: str | None = Header(default=None, alias="X-Booker-Org"),
):
    org_id = _org_id(db, user, body.organization_id, x_booker_org)
    favs = (
        db.query(Favorite)
        .filter(
            Favorite.id.in_(body.favorite_ids),
            Favorite.user_id == user.id,
            Favorite.organization_id == org_id,
            Favorite.target_type == body.target_type,
        )
        .all()
    )
    if len(favs) != len(set(body.favorite_ids)):
        raise HTTPException(400, "Некоторые favorite_ids не найдены в избранном")
    if not (2 <= len(favs) <= 4):
        raise HTTPException(400, "В подборку нужно 2–4 кандидата одного типа")

    token = secrets.token_urlsafe(24)
    row = SharedShortlist(
        owner_user_id=user.id,
        organization_id=org_id,
        target_type=body.target_type,
        title=(body.title or "Подборка").strip()[:255] or "Подборка",
        token=token,
        expires_at=utcnow() + timedelta(days=body.ttl_days),
    )
    db.add(row)
    db.flush()
    for idx, fav in enumerate(favs):
        name, city, summary = _snapshot(db, fav.target_type, fav.target_id)
        db.add(
            SharedShortlistItem(
                shortlist_id=row.id,
                target_id=fav.target_id,
                name=name,
                city=city,
                summary=summary,
                sort_order=idx,
            )
        )
    audit(
        db,
        actor_user_id=user.id,
        action="shortlist.created",
        entity_type="shared_shortlist",
        entity_id=row.id,
        payload={"target_type": body.target_type, "items": len(favs)},
    )
    db.commit()
    db.refresh(row)
    return _shortlist_out(row, include_token=True)


@router.post("/shortlists/{shortlist_id}/revoke")
def revoke_shortlist(
    shortlist_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    row = db.get(SharedShortlist, shortlist_id)
    if not row or row.owner_user_id != user.id:
        raise HTTPException(404, "Подборка не найдена")
    if row.revoked_at is None:
        row.revoked_at = utcnow()
        audit(
            db,
            actor_user_id=user.id,
            action="shortlist.revoked",
            entity_type="shared_shortlist",
            entity_id=row.id,
            payload={},
        )
        db.commit()
        db.refresh(row)
    return _shortlist_out(row, include_token=True)


@router.get("/shared/{token}")
def public_shared_shortlist(token: str, response: Response, db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    row = db.query(SharedShortlist).filter(SharedShortlist.token == token).one_or_none()
    if not row or row.revoked_at is not None or aware(row.expires_at) <= utcnow():
        raise HTTPException(
            404,
            "Ссылка недоступна",
            headers={"Cache-Control": "no-store"},
        )
    public_items = [
        it
        for it in sorted(row.items, key=lambda i: i.sort_order)
        if target_is_public(db, row.target_type, it.target_id)
    ]
    if not public_items:
        raise HTTPException(
            404,
            "Ссылка недоступна",
            headers={"Cache-Control": "no-store"},
        )
    # Public payload: no phones, private budget, chat, owner identity
    return {
        "title": row.title,
        "target_type": row.target_type,
        "expires_at": row.expires_at.isoformat(),
        "items": [
            {
                "target_id": it.target_id,
                "name": it.name,
                "city": it.city,
                "summary": it.summary,
                "profile_path": f"/{'artists' if row.target_type == 'artist' else 'venues'}/{it.target_id}",
            }
            for it in public_items
        ],
        "robots": "noindex",
    }


def _artist_compare_details(raw: str | None) -> dict:
    rider = _parse_rider(raw)
    formats = rider.get("formats")
    if isinstance(formats, list):
        rider["formats"] = [item for item in formats if isinstance(item, str)]
    travel = {}
    for key in ("travel", "travel_ok", "выезд"):
        value = rider.get(key)
        if isinstance(value, (str, bool)) or value in (0, 1):
            travel[key] = value
    return {"formats": _rider_formats(rider), "travel_ok": _rider_travel_ok(travel)}


def _compare_day(
    value: str | None,
    *,
    current: datetime | None = None,
) -> tuple[calendar_date | None, datetime | None, datetime | None]:
    if value is None:
        return None, None, None
    try:
        selected = calendar_date.fromisoformat(value)
    except ValueError as exc:
        raise HTTPException(400, "date: ожидается дата YYYY-MM-DD") from exc
    if selected.isoformat() != value:
        raise HTTPException(400, "date: ожидается дата YYYY-MM-DD")
    if selected < (current or now()).astimezone(MSK).date():
        raise HTTPException(400, "date: нельзя выбрать прошедший день")
    start = datetime.combine(selected, time.min, tzinfo=MSK).astimezone(timezone.utc)
    return selected, start, start + timedelta(days=1)


_INTERVAL_TIMESTAMP = re.compile(
    r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:[0-5]\d)"
)


def _compare_interval(
    selected: calendar_date | None,
    starts_at: str | None,
    ends_at: str | None,
    current: datetime,
) -> tuple[datetime, datetime] | None:
    if starts_at is None and ends_at is None:
        return None
    if selected is None or starts_at is None or ends_at is None:
        raise HTTPException(400, "Укажите дату и обе границы интервала")

    def parse(value: str) -> datetime:
        if not _INTERVAL_TIMESTAMP.fullmatch(value) or value.endswith("-00:00"):
            raise ValueError("Expected explicit RFC3339 timezone")
        return datetime.fromisoformat(value).astimezone(timezone.utc)

    try:
        start, end = parse(starts_at), parse(ends_at)
        start_date = start.astimezone(MSK).date()
        # Check that both explicit instants also have representable MSK times.
        end.astimezone(MSK)
    except (ValueError, OverflowError) as exc:
        raise HTTPException(400, "Некорректные границы интервала") from exc
    if start_date != selected or start <= current or end <= start:
        raise HTTPException(400, "Интервал должен начинаться в выбранную дату и в будущем")
    return start, end


def _compare_date_availability(
    db: Session,
    target_type: str,
    entities: list[Artist | Venue],
    resources_by_entity: dict[str, list[str]],
    day_start: datetime,
    day_end: datetime,
    *,
    interval: tuple[datetime, datetime] | None = None,
    current: datetime | None = None,
) -> dict[str, str]:
    """Return only a conservative public signal; never expose slots or blocking reasons."""
    current = current or now()
    available_resources: dict[str, str] = {}
    horizon_predicates = []
    unknown = {entity.id: "unknown" for entity in entities}
    for entity in entities:
        through = getattr(entity, "calendar_confirmed_through", None)
        if not through or aware(through) < (interval[1] if interval else day_end):
            continue
        if target_type == "venue" and (
            getattr(entity, "listing_origin", None) != "owner"
            or getattr(entity, "availability_mode", None) != "owner"
        ):
            continue
        entity_resources = resources_by_entity.get(entity.id, [])
        for resource_id in entity_resources:
            available_resources[resource_id] = entity.id
        if interval and entity_resources:
            horizon_predicates.append(and_(
                AvailabilitySlot.resource_id.in_(entity_resources),
                AvailabilitySlot.ends_at <= aware(through),
            ))
    if not available_resources:
        return unknown

    resource_type = "artist" if target_type == "artist" else "hall"
    # Keep candidate and blocker reads in one statement snapshot. A blocker
    # outside the selected day can still overlap a candidate that spans midnight.
    candidate_location = (
        AvailabilitySlot.starts_at < day_end,
        AvailabilitySlot.ends_at > day_start,
    )
    if interval:
        start, end = interval
        # Buffers are unbounded. Do not guess a maximum or ignore possible
        # adjacent interference. A directional EXISTS guard avoids materializing
        # buffered history and can conservatively yield unknown.
        peer = aliased(AvailabilitySlot)
        possible_buffer_conflict = select(peer.id).where(
            peer.resource_type == AvailabilitySlot.resource_type,
            peer.resource_id == AvailabilitySlot.resource_id,
            peer.status.in_(("busy", "held", "confirmed")),
            or_(
                and_(peer.buffer_after_min > 0, peer.starts_at < AvailabilitySlot.ends_at),
                and_(peer.buffer_before_min > 0, peer.ends_at > AvailabilitySlot.starts_at),
            ),
        ).correlate(AvailabilitySlot).exists()
        candidate_location = (
            AvailabilitySlot.starts_at <= start,
            AvailabilitySlot.ends_at >= end,
            or_(*horizon_predicates),
            AvailabilitySlot.buffer_before_min == 0,
            AvailabilitySlot.buffer_after_min == 0,
            ~possible_buffer_conflict,
        )
    open_candidates = (
        select(
            AvailabilitySlot.id,
            AvailabilitySlot.resource_id,
            AvailabilitySlot.starts_at,
            AvailabilitySlot.ends_at,
        )
        .where(
            AvailabilitySlot.resource_type == resource_type,
            AvailabilitySlot.resource_id.in_(available_resources),
            AvailabilitySlot.status == "open",
            AvailabilitySlot.starts_at > current,
            *candidate_location,
        )
        .cte("compare_open_candidates")
    )
    slots = (
        db.query(AvailabilitySlot)
        .filter(
            AvailabilitySlot.resource_type == resource_type,
            AvailabilitySlot.resource_id.in_(available_resources),
            or_(
                AvailabilitySlot.id.in_(select(open_candidates.c.id)),
                and_(
                    AvailabilitySlot.status.in_(("busy", "held", "confirmed")),
                    AvailabilitySlot.resource_id.in_(select(open_candidates.c.resource_id)),
                    AvailabilitySlot.starts_at
                    < select(func.max(open_candidates.c.ends_at)).scalar_subquery(),
                    AvailabilitySlot.ends_at
                    > select(func.min(open_candidates.c.starts_at)).scalar_subquery(),
                ),
            ),
        )
        .all()
    )
    grouped: dict[str, list[AvailabilitySlot]] = {}
    for slot in slots:
        grouped.setdefault(slot.resource_id, []).append(slot)

    result = dict(unknown)
    for resource_id, entity_id in available_resources.items():
        peers = grouped.get(resource_id, [])
        candidates = [
            slot
            for slot in open_slots_unmasked(peers, day_start=day_start, day_end=day_end)
            if aware(slot.starts_at) > current
        ]
        if any(
            not any(
                ranges_overlap(
                    candidate.starts_at, candidate.ends_at, blocker.starts_at, blocker.ends_at
                )
                for blocker in peers
                if blocker.status in {"held", "confirmed"}
            )
            for candidate in candidates
        ):
            result[entity_id] = "published_open"
    return result


def _compare_guest_count(
    target_type: str, value: str | None, request: Request | None
) -> int | None:
    if value is None:
        return None
    if target_type != "venue":
        raise HTTPException(400, "guest_count: только для площадок")
    if request is not None and len(request.query_params.getlist("guest_count")) != 1:
        raise HTTPException(400, "guest_count: укажите число один раз")
    # PostgreSQL Integer is signed 32-bit; no coercion or invented product limit.
    if not re.fullmatch(r"[1-9][0-9]{0,9}", value) or int(value) > 2147483647:
        raise HTTPException(400, "guest_count: ожидается положительное целое число")
    return int(value)


def _guest_fit_halls(venue: Venue, halls: list[VenueHall], count: int) -> list[str]:
    # Owner records can include a default capacity; this is a recorded figure,
    # never an attestation of capacity or actual suitability.
    if (
        venue.listing_origin != "owner"
        or venue.availability_mode != "owner"
        or venue.is_claimed is not True
        or venue.source_type != "owner_submission"
    ):
        return []
    return [
        hall.id for hall in halls
        if type(hall.capacity) is int and hall.capacity >= count
    ]


@router.get("/compare")
def compare_candidates(
    target_type: str = Query(...),
    ids: str = Query(..., description="Comma-separated 2–4 ids"),
    date: str | None = Query(default=None, description="Explicit Moscow calendar date, YYYY-MM-DD"),
    db: Session = Depends(get_db),
    starts_at: Annotated[str | None, Query(description="Explicit interval start RFC3339")] = None,
    ends_at: Annotated[str | None, Query(description="Explicit interval end RFC3339")] = None,
    guest_count: Annotated[str | None, Query(description="Explicit positive venue guest count")] = None,
    request: Request = None,
):
    normalized = target_type.strip().lower()
    if normalized not in ALLOWED_TYPES:
        raise HTTPException(400, "target_type: artist|venue")
    id_list = [x.strip() for x in ids.split(",") if x.strip()]
    if not (2 <= len(id_list) <= 4):
        raise HTTPException(400, "Нужно 2–4 id")
    if len(set(id_list)) != len(id_list):
        raise HTTPException(400, "Дубликаты id")
    requested_guests = _compare_guest_count(normalized, guest_count, request)
    current = now() if starts_at is not None or ends_at is not None else None
    selected_date, day_start, day_end = _compare_day(date, current=current)
    interval = None
    if current is not None:
        if request is not None and any(
            len(request.query_params.getlist(key)) > 1
            for key in ("date", "starts_at", "ends_at")
        ):
            raise HTTPException(400, "Дублирующиеся границы интервала")
        interval = _compare_interval(selected_date, starts_at, ends_at, current)

    columns: list[dict] = []
    organizations: dict[str, str] = {}
    entities: list[Artist | Venue] = []
    resources_by_entity: dict[str, list[str]] = {}
    if normalized == "artist":
        detail_fields = ["formats", "travel_ok", "review_count"]
        for aid in id_list:
            artist = db.get(Artist, aid)
            if not artist or not target_is_public(db, "artist", aid):
                raise HTTPException(404, f"Артист {aid} не найден")
            entities.append(artist)
            resources_by_entity[aid] = [artist.id]
            organizations[aid] = artist.organization_id
            columns.append(
                {
                    "id": artist.id,
                    "name": artist.name,
                    "city": artist.city or "неизвестно",
                    "category": getattr(artist, "category", None) or "неизвестно",
                    "verified": bool(artist.verified),
                    "capacity": None,
                    **_artist_compare_details(artist.rider_json),
                }
            )
    else:
        detail_fields = ["district", "metro", "hall_count", "review_count"]
        for vid in id_list:
            venue = db.get(Venue, vid)
            if not venue or not target_is_public(db, "venue", vid):
                raise HTTPException(404, f"Площадка {vid} не найдена")
            halls = db.query(VenueHall).filter(VenueHall.venue_id == venue.id).all()
            entities.append(venue)
            resources_by_entity[vid] = (
                _guest_fit_halls(venue, halls, requested_guests)
                if requested_guests is not None
                else [hall.id for hall in halls]
            )
            max_cap = max([h.capacity for h in halls], default=venue.capacity)
            organizations[vid] = venue.organization_id
            columns.append(
                {
                    "id": venue.id,
                    "name": venue.name,
                    "city": venue.city or "неизвестно",
                    "category": "venue",
                    "verified": bool(venue.verified),
                    "capacity": max_cap if max_cap else "неизвестно",
                    "district": (venue.district or "").strip() or None,
                    "metro": (venue.metro or "").strip() or None,
                    "hall_count": len(halls),
                }
            )

    if normalized == "artist":
        owner_id, amount = ArtistTariff.artist_id, ArtistTariff.honorarium_rub
    else:
        owner_id, amount = VenueTariff.venue_id, VenueTariff.honorarium_rub
    minimums = dict(
        db.query(owner_id, func.min(amount))
        .filter(owner_id.in_(id_list), amount > 0)
        .group_by(owner_id)
        .all()
    )
    reputations = {org_id: org_reputation(db, org_id) for org_id in set(organizations.values())}
    for column in columns:
        reputation = reputations[organizations[column["id"]]]
        column["review_count"] = reputation["review_count"]
        column["show_rating"] = reputation["show_rating"]
        if reputation["show_rating"]:
            column["average_rating"] = reputation["average_rating"]
        minimum = minimums.get(column["id"])
        column["honorarium_hint"] = (
            f"от {minimum:,} ₽".replace(",", " ") if minimum is not None else "по запросу"
        )

    fields = ["name", "city", "category", "verified", "capacity", "honorarium_hint"]
    result = {
        "target_type": normalized,
        "fields": fields,
        "detail_fields": detail_fields,
        "columns": columns,
        "note": (
            "Поля без данных помечены как «неизвестно». Цена — предварительный ориентир "
            "по минимальному тарифу. Итоговая стоимость зависит от условий события."
        ),
    }
    if requested_guests is not None:
        result["guest_count"] = requested_guests
        result["detail_fields"].append("guest_fit")
        result["note"] += (
            " Вместимость взята из карточки отдельного зала и не гарантирует "
            "фактическую рассадку или бронирование."
        )
        # Date/interval context below replaces this recorded capacity signal
        # with the joint fit + availability result for the same hall.
        for column in columns:
            column["guest_fit"] = (
                "recorded_fit" if resources_by_entity[column["id"]] else "unknown"
            )
    if selected_date is not None:
        availability = _compare_date_availability(
            db, normalized, entities, resources_by_entity, day_start, day_end,
            interval=interval, current=current,
        )
        if requested_guests is not None:
            for column in columns:
                column["guest_fit"] = (
                    "published_fit" if availability[column["id"]] == "published_open" else "unknown"
                )
        else:
            field = "availability_on_interval" if interval else "availability_on_date"
            for column in columns:
                column[field] = availability[column["id"]]
            result["detail_fields"].append(field)
        result["availability_date"] = selected_date.isoformat()
        if interval:
            result["availability_starts_at"], result["availability_ends_at"] = (
                value.isoformat().replace("+00:00", "Z") for value in interval
            )
            result["note"] += (
                " Опубликованное окно не гарантирует бронирование. "
                "При неполном подтверждении или возможном конфликте, включая буферы, "
                "нет подтверждённых данных."
            )
    return result
