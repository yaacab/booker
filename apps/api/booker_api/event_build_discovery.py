"""Internal bounded discovery of public build-preview candidates.

No route or writes. A trusted caller supplies the explicit event/role context.
Incomplete search is a first-class result, never evidence of a globally optimal
composition. Missing price/availability/capacity is not a negative assertion.
"""

from dataclasses import dataclass
from datetime import datetime, timezone

from sqlalchemy import func
from sqlalchemy.orm import Session

from booker_api.compatibility_evidence import load_public_compatibility_evidence
from booker_api.composition import PILOT_CATEGORIES
from booker_api.event_build_candidates import (
    MAX_PER_SLOT,
    EnumerationLimitExceeded,
    SlotPool,
    enumerate_compositions,
)
from booker_api.event_build_preview import BuildItem, PlanCandidate, RankRequest
from booker_api.event_compatibility import (
    CompatibilityContext,
    _aware,
    _key,
    _positive,
    evaluate_compatibility,
)
from booker_api.models import Artist, ArtistTariff, Venue, VenueHall
from booker_api.publication_eligibility import (
    batch_publication_eligibility,
    bounded_venue_publication_eligibility,
)
from booker_api.routers.catalog import _org_account_flags, _search_page_candidates
from booker_api.routers.shortlists import MSK, _guest_fit_halls
from booker_api.security import now

MAX_EVALUATIONS = 16
ARTIST_CATEGORY_CODES = frozenset(code for code, *_ in PILOT_CATEGORIES if code != "venue")


@dataclass(frozen=True)
class DiscoveryContext:
    city: str
    starts_at: datetime
    ends_at: datetime
    guest_count: int
    # Slot identifiers and artist category codes are independently explicit.
    artist_categories: tuple[tuple[str, str], ...]
    requires_assembly: bool = False
    requires_equipment: bool = False
    equipment_requirements: tuple[tuple[str, int], ...] | None = None


@dataclass(frozen=True)
class DiscoveryResult:
    request: RankRequest
    context: DiscoveryContext
    pools: tuple[SlotPool, ...]
    complete: bool


@dataclass(frozen=True)
class EvaluatedCandidates:
    candidates: tuple[PlanCandidate, ...]
    complete: bool


def _validate(db: Session, request: RankRequest, context: DiscoveryContext) -> None:
    if db.new or db.dirty or db.deleted:
        raise ValueError("Discovery requires a clean read-only session")
    if (
        type(context.city) is not str or not 0 < len(context.city) <= 128
        or context.city.strip() != context.city
        or not _aware(context.starts_at) or not _aware(context.ends_at)
        or not now() < context.starts_at.astimezone(timezone.utc)
        < context.ends_at.astimezone(timezone.utc)
        or type(context.guest_count) is not int
        or not 0 < context.guest_count <= 2_147_483_647
        or type(context.requires_assembly) is not bool
        or type(context.requires_equipment) is not bool
    ):
        raise ValueError("Invalid explicit event context")
    try:
        context.starts_at.astimezone(MSK)
        context.ends_at.astimezone(MSK)
    except (ValueError, OverflowError) as exc:
        raise ValueError("Invalid Moscow time boundary") from exc
    equipment = context.equipment_requirements
    if equipment and not context.requires_equipment:
        raise ValueError("Nonempty equipment requirements require a compatibility check")
    if equipment is not None and (
        type(equipment) is not tuple or len(equipment) > 16
        or not all(
            type(entry) is tuple and len(entry) == 2 and _key(entry[0]) and _positive(entry[1])
            for entry in equipment
        )
        or len({key for key, _ in equipment}) != len(equipment)
    ):
        raise ValueError("Invalid bounded equipment requirements")
    artist_slots = {slot for slot, kind in request.slot_types if kind == "artist"}
    if (
        sum(kind == "venue" for _, kind in request.slot_types) > 1
        or type(context.artist_categories) is not tuple
        or len(context.artist_categories) != len(artist_slots)
        or not all(
            type(entry) is tuple and len(entry) == 2
            and type(entry[0]) is str and type(entry[1]) is str
            and entry[1] in ARTIST_CATEGORY_CODES
            for entry in context.artist_categories
        )
        or {slot for slot, _ in context.artist_categories} != artist_slots
    ):
        raise ValueError("Missing or invalid exact artist category mapping")


def _rows(
    db: Session, request: RankRequest, context: DiscoveryContext, slot: str, kind: str,
) -> tuple[list[Artist | Venue], bool]:
    category = dict(context.artist_categories).get(slot)
    pin = next((pin for pin in request.pins if pin.slot == slot), None)
    if pin:
        model = Artist if kind == "artist" else Venue
        row = db.get(model, pin.resource_id, populate_existing=True)
        return ([row] if row is not None else []), True
    # One bounded ID window per role. No raw slot/calendar scan.
    rows, more = _search_page_candidates(
        db, city=context.city, category=category, include_artists=kind == "artist",
        include_venues=kind == "venue", after=None,
    )
    return [row for row_kind, row in rows if row_kind == kind], not more


def _pool(
    db: Session, request: RankRequest, context: DiscoveryContext, slot: str, kind: str,
) -> tuple[SlotPool, bool]:
    raw, complete = _rows(db, request, context, slot, kind)
    category = dict(context.artist_categories).get(slot)
    pin = next((pin for pin in request.pins if pin.slot == slot), None)
    candidates: list[Artist | Venue] = []
    oversized: list[Venue] = []
    halls_by_venue: dict[str, list[VenueHall]] = {}
    seen: set[str] = set()
    for item in raw:
        model = Artist if kind == "artist" else Venue
        # Refresh to avoid stale identity-map publication state on re-validation.
        row = db.get(model, item.id, populate_existing=True)
        if row is None or row.id in seen or row.city != context.city:
            continue
        seen.add(row.id)
        if kind == "artist":
            if row.category != category:
                continue
        else:
            # Publication gate checks *each* hall; skip large hall collections
            # rather than materialize unbounded rows or silently drop a hall.
            halls = (
                db.query(VenueHall).filter(VenueHall.venue_id == row.id)
                .order_by(VenueHall.id).limit(MAX_PER_SLOT + 1).populate_existing().all()
            )
            if len(halls) > MAX_PER_SLOT:
                # A private row's count must not influence the public completion
                # signal. Defer the cap decision to the bounded canonical gate.
                oversized.append(row)
                continue
            eligible_halls = set(_guest_fit_halls(row, halls, 1))
            halls_by_venue[row.id] = [
                h for h in halls if h.id in eligible_halls
                and (pin is None or h.id == pin.hall_id)
            ]
            if not halls_by_venue[row.id]:
                continue
        candidates.append(row)

    end = context.ends_at.astimezone(timezone.utc)
    eligibility = batch_publication_eligibility(
        db, candidates if kind == "artist" else [], candidates if kind == "venue" else [],
        required_through=end,
    )
    accounts, qa_only = _org_account_flags(
        db, [row.organization_id for row in [*candidates, *oversized]],
    )
    for venue in oversized:
        if (
            venue.organization_id in qa_only or venue.listing_origin != "owner"
            or venue.availability_mode != "owner" or venue.is_claimed is not True
            or venue.source_type != "owner_submission"
            or not bounded_venue_publication_eligibility(
                db, venue, required_through=end,
            ).eligible
        ):
            continue
        if pin is not None:
            hall = db.get(VenueHall, pin.hall_id, populate_existing=True)
            if hall is None or hall.venue_id != venue.id or not _guest_fit_halls(venue, [hall], 1):
                continue
        complete = False
    allowed = [
        row for row in candidates
        if eligibility[(kind, row.id)].eligible and row.organization_id not in qa_only
        and (kind != "artist" or row.organization_id in accounts)
    ]
    prices = {}
    duration = end - context.starts_at.astimezone(timezone.utc)
    seconds = duration.total_seconds()
    # Do not multiply a short tariff, prorate a long one, or infer hall-specific
    # rents. Only an explicitly matching hours tariff is a usable reference.
    if kind == "artist" and allowed and seconds % 3600 == 0:
        prices = dict(
            db.query(ArtistTariff.artist_id, func.min(ArtistTariff.honorarium_rub))
            .filter(
                ArtistTariff.artist_id.in_([r.id for r in allowed]),
                ArtistTariff.hours == int(seconds // 3600),
                ArtistTariff.honorarium_rub > 0,
            ).group_by(ArtistTariff.artist_id).all()
        )
    items: list[BuildItem] = []
    for row in allowed:
        if kind == "artist":
            items.append(BuildItem(slot, "artist", row.id, None, prices.get(row.id)))
        else:
            items.extend(
                BuildItem(slot, "venue", row.id, hall.id, None)
                for hall in halls_by_venue[row.id]
            )
    items.sort(key=lambda i: (i.resource_id, i.hall_id or ""))
    if len(items) > MAX_PER_SLOT:
        complete = False
    return SlotPool(slot, tuple(items[:MAX_PER_SLOT])), complete


def discover_public_pools(
    db: Session, request: RankRequest, context: DiscoveryContext,
) -> DiscoveryResult:
    """Bounded current public catalog eligibility; not a booking check."""
    _validate(db, request, context)
    pools = []
    complete = True
    with db.no_autoflush:
        for slot, kind in sorted(request.slot_types):
            pool, exhausted = _pool(db, request, context, slot, kind)
            pools.append(pool)
            complete = complete and exhausted
    return DiscoveryResult(request, context, tuple(pools), complete)


def evaluate_public_candidates(
    db: Session, request: RankRequest, context: DiscoveryContext, discovery: DiscoveryResult,
) -> EvaluatedCandidates:
    """Project exact public compatibility within a bounded composition batch."""
    if discovery.request != request or discovery.context != context:
        raise ValueError("Discovery belongs to another request context")
    current = discover_public_pools(db, request, context)
    # Intersect exact identities AND prices; stale/changed facts never survive.
    current_pools = {pool.slot: set(pool.items) for pool in current.pools}
    stable = tuple(
        SlotPool(pool.slot, tuple(i for i in pool.items if i in current_pools.get(pool.slot, set())))
        for pool in discovery.pools
    )
    compositions = enumerate_compositions(request, stable)
    if len(compositions) > MAX_EVALUATIONS:
        raise EnumerationLimitExceeded("Compatibility evaluation exceeds preview bound")
    evaluated = []
    with db.no_autoflush:
        for items in compositions:
            venue = next((i for i in items if i.resource_type == "venue"), None)
            state = "unknown"
            if venue is not None:
                compatibility = CompatibilityContext(
                    venue.resource_id, venue.hall_id, context.guest_count,
                    context.starts_at, context.ends_at, now(),
                    tuple(i.resource_id for i in items if i.resource_type == "artist"),
                    context.requires_assembly, context.requires_equipment,
                    context.equipment_requirements,
                )
                evidence = load_public_compatibility_evidence(db, compatibility)
                state = evaluate_compatibility(compatibility, evidence).overall
            evaluated.append(PlanCandidate(items, state))
    # Revalidate current public eligibility and exact price after potentially
    # longer interval reads. A changed candidate is removed, not silently
    # reinterpreted under stale compatibility evidence.
    final = discover_public_pools(db, request, context)
    latest = {pool.slot: set(pool.items) for pool in final.pools}
    retained = tuple(
        row for row in evaluated
        if all(i in latest.get(i.slot, set()) for i in row.items)
    )
    complete = (
        discovery.complete and current.complete and final.complete
        and discovery.pools == current.pools == final.pools
        and len(retained) == len(evaluated)
    )
    return EvaluatedCandidates(retained, complete)
