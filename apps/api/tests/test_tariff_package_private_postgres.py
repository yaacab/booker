"""Opt-in PostgreSQL route regression for writer-only tariff package drafts."""

import json
import os
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException, Response
from fastapi import Request as FastAPIRequest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from alembic import command
from booker_api.models import (
    Artist,
    ArtistTariff,
    AvailabilitySlot,
    Booking,
    Event,
    Offer,
    OfferVersion,
    Organization,
    Payment,
    Request,
    TeamMember,
    User,
    Venue,
    VenueHall,
    VenuePhoto,
    VenueTariff,
)
from booker_api.routers import catalog
from booker_api.schemas import TariffIn, TariffPatchIn
from tests.postgres_harness import isolated_postgres_schema

PRIVATE_VALUE = {
    "version": 1,
    "tariff_unit": "event",
    "items": [{"category": "sound", "label": "Синтетический микшер", "fulfilment": "included"}],
}
GENERIC_ERROR = "Некорректные данные пакета тарифа"


@pytest.mark.postgres_integration
@pytest.mark.parametrize("role", ["artist", "venue"])
def test_postgres_private_tariff_package_roundtrip_and_legacy_offer(role):
    dsn = os.environ.get("TEST_POSTGRES_DSN")
    if not dsn:
        pytest.skip("Dedicated PostgreSQL fixture required")
    if os.environ.get("BOOKER_RUNTIME_ENV") != "test":
        pytest.fail("Private package integration requires the isolated test runtime")

    current = datetime.now(timezone.utc)
    with isolated_postgres_schema(dsn) as (engine, config, _schema):
        assert engine.dialect.name == "postgresql"
        command.upgrade(config, "head")
        with Session(engine) as db:
            owner, manager, viewer, outsider = [
                User(full_name=f"Synthetic PG {kind}", email=f"pg-package-{kind}@booker.test")
                for kind in ("owner", "manager", "viewer", "outsider")
            ]
            supplier = Organization(name="Synthetic PG supplier", kind=role)
            foreign_org = Organization(name="Synthetic PG foreign venue", kind="venue")
            customer = Organization(name="Synthetic PG customer", kind="customer")
            db.add_all([owner, manager, viewer, outsider, supplier, foreign_org, customer])
            db.flush()
            db.add_all(
                [
                    TeamMember(organization_id=supplier.id, user_id=user.id, role=membership)
                    for user, membership in (
                        (owner, "owner"),
                        (manager, "manager"),
                        (viewer, "viewer"),
                    )
                ]
            )
            db.add(TeamMember(organization_id=foreign_org.id, user_id=outsider.id, role="owner"))
            evidence = {
                "organization_id": supplier.id,
                "name": "Synthetic PG supplier profile",
                "verified": True,
                "verified_status": "approved",
                "publication_enabled": True,
                "calendar_confirmed_through": current + timedelta(days=90),
                "calendar_confirmed_at": current,
                "calendar_confirmed_by_user_id": owner.id,
            }
            value = dict(PRIVATE_VALUE)
            wrong_hall_ids = []
            if role == "artist":
                profile = Artist(
                    **evidence,
                    media_url="https://example.invalid/profile",
                    media_source_url="https://example.invalid/source",
                    media_rights_status="owned",
                    media_rights_attested_at=current,
                    media_rights_attested_by_user_id=owner.id,
                )
                model = ArtistTariff
                create_route = catalog.add_tariff
                patch_route = catalog.patch_artist_tariff
                read_route = catalog.get_artist
                db.add(profile)
                db.flush()
                resource_type, resource_id = "artist", profile.id
                filter_column = ArtistTariff.artist_id
            else:
                profile = Venue(**evidence, is_claimed=True, moderation_status="published")
                same_org_venue = Venue(organization_id=supplier.id, name="Synthetic same-org venue")
                foreign_venue = Venue(
                    organization_id=foreign_org.id, name="Synthetic foreign venue"
                )
                db.add_all([profile, same_org_venue, foreign_venue])
                db.flush()
                same_hall, other_hall, foreign_hall = [
                    VenueHall(venue_id=venue.id, name="Synthetic PG hall", capacity=100)
                    for venue in (profile, same_org_venue, foreign_venue)
                ]
                db.add_all([same_hall, other_hall, foreign_hall])
                db.add(
                    VenuePhoto(
                        venue_id=profile.id,
                        photo_url="https://example.invalid/venue",
                        photo_source_url="https://example.invalid/source",
                        photo_rights_status="owned",
                        rights_attested_at=current,
                        rights_attested_by_user_id=owner.id,
                    )
                )
                db.flush()
                value["venue"] = {"hall_id": same_hall.id, "guest_limit": 50}
                wrong_hall_ids = [other_hall.id, foreign_hall.id, "missing-synthetic-hall"]
                model = VenueTariff
                create_route = catalog.add_venue_tariff
                patch_route = catalog.patch_venue_tariff
                read_route = catalog.get_venue
                resource_type, resource_id = "hall", same_hall.id
                filter_column = VenueTariff.venue_id
            profile_id = profile.id
            db.add(
                AvailabilitySlot(
                    resource_type=resource_type,
                    resource_id=resource_id,
                    starts_at=current + timedelta(days=10),
                    ends_at=current + timedelta(days=10, hours=3),
                    status="open",
                )
            )
            db.commit()

            def create(body, user=owner):
                return create_route(profile_id, TariffIn(**body), user=user, db=db)

            tariff_id = create(
                {
                    "title": "Синтетический тариф",
                    "honorarium_rub": 80000,
                    "public_package": value,
                }
            )["id"]

            def patch(body, user=manager):
                data = TariffPatchIn(**body) if role == "artist" else body
                return patch_route(profile_id, tariff_id, data, user=user, db=db)

            def read(user):
                response = Response()
                request = FastAPIRequest({"type": "http", "method": "GET", "headers": []})
                data = read_route(profile_id, request=request, response=response, user=user, db=db)
                row = next(item for item in data["tariffs"] if item["id"] == tariff_id)
                return row, response.headers

            def stored():
                title, price, raw = db.execute(
                    select(
                        model.title,
                        model.honorarium_rub,
                        func.convert_to(model.public_package_json, "UTF8"),
                    ).where(model.id == tariff_id)
                ).one()
                return title, price, bytes(raw) if raw is not None else None

            row, headers = read(owner)
            assert row["public_package"] == value
            assert headers["cache-control"] == "private, no-store"
            assert headers["vary"] == "Authorization"
            assert json.loads(stored()[2]) == value
            assert read(manager)[0]["public_package"] == value

            # Positive public profile eligibility is part of the fixture: nonwriters
            # get the historical tariff fields, never the private V1 package.
            for user in (viewer, outsider, None):
                public_row, _headers = read(user)
                assert public_row == {
                    "id": tariff_id,
                    "title": "Синтетический тариф",
                    "honorarium_rub": 80000,
                }
            for user in (viewer, outsider):
                with pytest.raises(HTTPException) as error:
                    patch({"public_package": None}, user=user)
                assert error.value.status_code == 403
                db.rollback()

            # Historical offer snapshot, inserted without any booking/notification
            # workflow. Package edits must not change existing financial terms.
            event = Event(
                organization_id=customer.id,
                title="Synthetic PG historical event",
                event_date=current + timedelta(days=10),
            )
            db.add(event)
            db.flush()
            booking_request = Request(
                event_id=event.id,
                resource_type=resource_type,
                resource_id=resource_id,
                supplier_org_id=supplier.id,
            )
            db.add(booking_request)
            db.flush()
            offer = Offer(request_id=booking_request.id)
            db.add(offer)
            db.flush()
            version = OfferVersion(
                offer_id=offer.id,
                honorarium_rub=80000,
                commission_rate=0.15,
                commission_rub=12000,
                total_rub=92000,
                advance_rub=0,
                balance_rub=92000,
                terms="Synthetic historical terms",
            )
            db.add(version)
            db.flush()
            offer.active_version_id = version.id
            db.commit()
            history_query = (
                select(
                    OfferVersion.id,
                    OfferVersion.honorarium_rub,
                    OfferVersion.commission_rub,
                    OfferVersion.total_rub,
                    OfferVersion.terms,
                    Offer.active_version_id,
                )
                .select_from(OfferVersion)
                .join(Offer, Offer.id == OfferVersion.offer_id)
                .where(OfferVersion.id == version.id)
            )
            historical = db.execute(history_query).one()
            assert historical[1:4] == (80000, 12000, 92000)

            # Store noncanonical, UTF-8 legacy bytes and explicitly omit package on
            # the legacy price/title PATCH. PostgreSQL must preserve the exact bytes.
            raw = json.dumps(value, indent=2, ensure_ascii=False) + "\n"
            db.get(model, tariff_id).public_package_json = raw
            db.commit()
            patch({"title": "Новый тариф", "honorarium_rub": 90000})
            assert stored() == ("Новый тариф", 90000, raw.encode("utf-8"))
            assert read(owner)[0]["public_package"] == value

            for wrong_id in wrong_hall_ids:
                wrong_value = {**value, "venue": {"hall_id": wrong_id, "guest_limit": 50}}
                with pytest.raises(HTTPException) as patch_error:
                    patch({"public_package": wrong_value, "honorarium_rub": 1})
                assert (patch_error.value.status_code, patch_error.value.detail) == (
                    422,
                    GENERIC_ERROR,
                )
                db.rollback()
                assert stored() == ("Новый тариф", 90000, raw.encode("utf-8"))
                with pytest.raises(HTTPException) as create_error:
                    create(
                        {
                            "title": "Не создавать",
                            "honorarium_rub": 1,
                            "public_package": wrong_value,
                        }
                    )
                assert (create_error.value.status_code, create_error.value.detail) == (
                    422,
                    GENERIC_ERROR,
                )
                db.rollback()
                assert db.query(model).filter(filter_column == profile_id).count() == 1

            changed = {**value, "duration_minutes": 180}
            patch({"public_package": changed})
            assert read(owner)[0]["public_package"] == changed
            assert json.loads(stored()[2]) == changed
            assert stored()[:2] == ("Новый тариф", 90000)
            patch({"public_package": None})
            assert stored() == ("Новый тариф", 90000, None)
            assert read(owner)[0]["public_package"] is None
            for user in (viewer, outsider, None):
                assert "public_package" not in read(user)[0]
            assert db.execute(history_query).one() == historical
            assert db.query(Booking).count() == db.query(Payment).count() == 0
