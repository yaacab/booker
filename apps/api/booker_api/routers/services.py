from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import or_, update
from sqlalchemy.orm import Session

from booker_api.db import get_db
from booker_api.models import Artist, ArtistTariff, Organization, Service, User, Venue
from booker_api.publication_eligibility import (
    artist_publication_eligibility,
    venue_publication_eligibility,
)
from booker_api.schemas import (
    ServiceFromTemplateIn,
    ServiceIn,
    ServiceOut,
    ServicePatchIn,
    ServiceProfileBindingIn,
)
from booker_api.security import audit, current_user, require_org_member, require_org_writer
from booker_api.service_templates import SERVICE_TEMPLATES, get_template
from booker_api.supply_completeness import supply_completeness as compute_supply_completeness

router = APIRouter(tags=["services"])


def _out(row: Service) -> dict:
    return ServiceOut.model_validate(row).model_dump()


def _service_profile(db: Session, row: Service) -> Artist | Venue | None:
    if row.resource_type == "artist" and row.resource_id:
        profile = db.get(Artist, row.resource_id)
    elif row.resource_type == "venue" and row.resource_id:
        profile = db.get(Venue, row.resource_id)
    else:
        return None
    if not profile or profile.organization_id != row.organization_id:
        return None
    if isinstance(profile, Artist) and profile.category != row.category_code:
        return None
    if isinstance(profile, Venue) and row.category_code != "venue":
        return None
    return profile


def _binding_for_create(db: Session, body: ServiceIn) -> tuple[str | None, str | None]:
    if body.resource_type and body.resource_id:
        profile = (
            db.get(Artist, body.resource_id)
            if body.resource_type == "artist"
            else db.get(Venue, body.resource_id)
        )
        if not profile or profile.organization_id != body.organization_id:
            raise HTTPException(404, "Профиль не найден")
        if isinstance(profile, Artist) and profile.category != body.category_code:
            raise HTTPException(400, "Категория услуги не совпадает с категорией артиста")
        if isinstance(profile, Venue) and body.category_code != "venue":
            raise HTTPException(400, "Профиль площадки требует категорию venue")
        return body.resource_type, body.resource_id
    artists = db.query(Artist).filter(Artist.organization_id == body.organization_id).all()
    venues = db.query(Venue).filter(Venue.organization_id == body.organization_id).all()
    if len(artists) + len(venues) == 1:
        if artists and artists[0].category == body.category_code:
            return "artist", artists[0].id
        if venues and body.category_code == "venue":
            return "venue", venues[0].id
    return None, None


@router.post("/services")
def create_service(body: ServiceIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    require_org_writer(db, user, body.organization_id)
    resource_type, resource_id = _binding_for_create(db, body)
    row = Service(
        organization_id=body.organization_id,
        resource_type=resource_type,
        resource_id=resource_id,
        category_code=body.category_code,
        title=body.title,
        description=body.description,
        city=body.city,
        published=body.published,
        honorarium_rub=body.honorarium_rub,
    )
    db.add(row)
    db.flush()
    audit(
        db,
        actor_user_id=user.id,
        action="service.created",
        entity_type="service",
        entity_id=row.id,
        payload={"organization_id": body.organization_id, "category_code": body.category_code},
    )
    db.commit()
    db.refresh(row)
    return _out(row)


@router.get("/service-templates")
def list_service_templates():
    return {"items": list(SERVICE_TEMPLATES)}


@router.post("/services/from-template")
def create_service_from_template(
    body: ServiceFromTemplateIn,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    require_org_writer(db, user, body.organization_id)
    tpl = get_template(body.template_id)
    if not tpl:
        raise HTTPException(404, "Шаблон не найден")
    return create_service(
        ServiceIn(
            organization_id=body.organization_id,
            resource_type=body.resource_type,
            resource_id=body.resource_id,
            category_code=tpl["category_code"],
            title=tpl["title"],
            description=tpl["description"],
            city=body.city,
            honorarium_rub=body.honorarium_rub,
        ),
        user=user,
        db=db,
    )


@router.put("/services/{service_id}/profile")
def bind_service_profile(
    service_id: str,
    body: ServiceProfileBindingIn,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    row = db.get(Service, service_id)
    if not row:
        raise HTTPException(404, "Услуга не найдена")
    require_org_writer(db, user, row.organization_id)
    resource_type, resource_id = _binding_for_create(
        db,
        ServiceIn(
            organization_id=row.organization_id,
            category_code=row.category_code,
            title=row.title,
            resource_type=body.resource_type,
            resource_id=body.resource_id,
        ),
    )
    if row.resource_type != resource_type or row.resource_id != resource_id:
        row.resource_type = resource_type
        row.resource_id = resource_id
        audit(
            db,
            actor_user_id=user.id,
            action="service.profile_bound",
            entity_type="service",
            entity_id=row.id,
            payload={"resource_type": resource_type, "resource_id": resource_id},
        )
        db.commit()
    return _out(row)


@router.patch("/services/{service_id}")
def patch_service(
    service_id: str,
    body: ServicePatchIn,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    draft_only: bool = False,
):
    row = db.get(Service, service_id)
    if not row:
        raise HTTPException(404, "Услуга не найдена")
    require_org_writer(db, user, row.organization_id)
    patch = body.model_dump(exclude_unset=True)
    if draft_only:
        organization_id = row.organization_id
        if set(patch) - {"title", "description", "honorarium_rub"}:
            raise HTTPException(422, "Можно изменить только название, описание и цену черновика")
        patch = {key: value.strip() if isinstance(value, str) else value for key, value in patch.items()}
        if ("title" in patch and not patch["title"]) or ("description" in patch and patch["description"] is None):
            raise HTTPException(422, "Укажите название и текст описания")
        if patch.get("honorarium_rub") is not None and patch["honorarium_rub"] > 2_147_483_647:
            raise HTTPException(422, "Цена не помещается в поддерживаемый диапазон")
        # A stale UI cannot edit an already public service. The write predicate,
        # not a preceding read of the flag, is the concurrency boundary.
        differences = [getattr(Service, key).is_distinct_from(value) for key, value in patch.items()]
        result = db.execute(
            update(Service)
            .where(Service.id == service_id, Service.organization_id == organization_id,
                   Service.published.is_(False), or_(*differences))
            .values(**patch)
            .execution_options(synchronize_session=False)
        )
        if result.rowcount != 1:
            current = db.get(Service, service_id, populate_existing=True)
            if current is None:
                raise HTTPException(404, "Услуга не найдена")
            if current.published is not False or current.organization_id != organization_id:
                raise HTTPException(409, "Услуга больше не является черновиком")
            # An identical request (e.g. after a lost response) is a no-op.
            if any(getattr(current, key) != value for key, value in patch.items()):
                raise HTTPException(409, "Черновик изменился — обновите список")
            return _out(current)
    else:
        for key, value in patch.items():
            setattr(row, key, value.strip() if isinstance(value, str) else value)
    audit(
        db,
        actor_user_id=user.id,
        action="service.updated",
        entity_type="service",
        entity_id=row.id,
        payload={"fields": sorted(patch)},
    )
    db.commit()
    db.refresh(row)
    return _out(row)


@router.delete("/services/{service_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_service(
    service_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    row = db.get(Service, service_id)
    if not row:
        raise HTTPException(404, "Услуга не найдена")
    require_org_writer(db, user, row.organization_id)
    audit(
        db,
        actor_user_id=user.id,
        action="service.deleted",
        entity_type="service",
        entity_id=row.id,
        payload={"organization_id": row.organization_id, "title": row.title},
    )
    db.delete(row)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/services/{service_id}/sync-tariff")
def sync_service_to_artist_tariff(
    service_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    """Create ArtistTariff from a bound artist service when catalog tariff is missing."""
    row = db.get(Service, service_id)
    if not row:
        raise HTTPException(404, "Услуга не найдена")
    require_org_writer(db, user, row.organization_id)
    if row.resource_type != "artist" or not row.resource_id:
        raise HTTPException(409, "Сначала привяжите услугу к профилю артиста")
    if row.honorarium_rub is None or row.honorarium_rub < 1:
        raise HTTPException(400, "У услуги должна быть цена")
    artist = db.get(Artist, row.resource_id)
    if not artist or artist.organization_id != row.organization_id:
        raise HTTPException(404, "Профиль артиста не найден")
    existing = (
        db.query(ArtistTariff)
        .filter(
            ArtistTariff.artist_id == artist.id,
            ArtistTariff.title == row.title,
            ArtistTariff.honorarium_rub == row.honorarium_rub,
        )
        .one_or_none()
    )
    if existing:
        return {"id": existing.id, "created": False, "title": existing.title}
    tariff = ArtistTariff(
        artist_id=artist.id,
        title=row.title,
        honorarium_rub=row.honorarium_rub,
        hours=2,
    )
    db.add(tariff)
    db.flush()
    audit(
        db,
        actor_user_id=user.id,
        action="service.tariff_synced",
        entity_type="service",
        entity_id=row.id,
        payload={"tariff_id": tariff.id, "artist_id": artist.id},
    )
    db.commit()
    db.refresh(tariff)
    return {"id": tariff.id, "created": True, "title": tariff.title}


@router.get("/services/public")
def list_public_services(
    category: str | None = Query(None),
    city: str | None = Query(None),
    budget_max: int | None = Query(None, ge=0),
    db: Session = Depends(get_db),
):
    """Public discovery of published services bound to eligible supply profiles."""
    q = db.query(Service).filter(Service.published.is_(True))
    if category:
        q = q.filter(Service.category_code == category.strip().lower())
    if city and city.strip():
        q = q.filter(Service.city == city.strip())
    if budget_max is not None:
        q = q.filter(
            Service.honorarium_rub.is_not(None),
            Service.honorarium_rub <= budget_max,
        )
    items = []
    for row in q.order_by(Service.title.asc(), Service.id.asc()).all():
        profile = _service_profile(db, row)
        if isinstance(profile, Artist):
            eligible = artist_publication_eligibility(db, profile).eligible
        elif isinstance(profile, Venue):
            eligible = venue_publication_eligibility(db, profile).eligible
        else:
            eligible = False
        if not eligible:
            continue
        payload = _out(row)
        payload.update(
            {
                "profile_name": profile.name,
                "profile_verified": bool(getattr(profile, "verified", False)),
                "media_url": getattr(profile, "media_url", None),
                "profile_href": (
                    f"/artists/{profile.id}"
                    if isinstance(profile, Artist)
                    else f"/venues/{profile.id}"
                ),
            }
        )
        items.append(payload)
    return {"items": items}


@router.get("/organizations/{org_id}/supply-completeness")
def get_supply_completeness(
    org_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    require_org_member(db, user, org_id)
    org = db.get(Organization, org_id)
    if not org:
        raise HTTPException(404, "Организация не найдена")
    return compute_supply_completeness(db, org)


@router.get("/services")
def list_services(
    organization_id: str = Query(...),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    require_org_member(db, user, organization_id)
    rows = db.query(Service).filter(Service.organization_id == organization_id).all()
    return {"items": [_out(row) for row in rows]}
