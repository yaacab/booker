"""Opt-in PostgreSQL proof of same-hall guest count and date/interval comparison."""

import os
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import event, select
from sqlalchemy.orm import Session

from alembic import command
from booker_api.models import (
    AvailabilitySlot,
    Booking,
    BookingHold,
    Organization,
    TeamMember,
    User,
    Venue,
    VenueHall,
    VenuePhoto,
    VenueTariff,
)
from booker_api.routers.shortlists import MSK, _compare_day, compare_candidates
from tests.postgres_harness import isolated_postgres_schema


@pytest.mark.postgres_integration
def test_postgres_compare_guest_count_same_hall():
    dsn = os.environ.get("TEST_POSTGRES_DSN")
    if not dsn:
        pytest.skip("Dedicated PostgreSQL fixture required")

    current = datetime.now(timezone.utc)
    selected = (current.astimezone(MSK).date() + timedelta(days=5)).isoformat()
    _, start, _ = _compare_day(selected)
    assert start is not None
    start += timedelta(hours=2)
    end = start + timedelta(hours=2)

    with isolated_postgres_schema(dsn) as (engine, config, _schema):
        command.upgrade(config, "head")
        with Session(engine) as db:
            owner = User(full_name="Synthetic guest compare owner", email="pg-guests@booker.test")
            org = Organization(name="Synthetic guest compare", kind="venue")
            db.add_all([owner, org])
            db.flush()
            db.add(TeamMember(user_id=owner.id, organization_id=org.id, role="owner"))
            ids, hall_ids, expected_loaded = [], [], set()
            for index, capacities in enumerate(((120, 40), (90, 90), (120, 40))):
                venue = Venue(
                    organization_id=org.id, name=f"Synthetic venue {index}", capacity=1000,
                    verified=True, verified_status="approved", publication_enabled=True,
                    calendar_confirmed_at=current, calendar_confirmed_by_user_id=owner.id,
                    calendar_confirmed_through=current + timedelta(days=60),
                    listing_origin="owner", availability_mode="owner", is_claimed=True,
                    source_type="owner_submission", moderation_status="published",
                )
                db.add(venue)
                db.flush()
                ids.append(venue.id)
                db.add_all([
                    VenueTariff(venue_id=venue.id, title="Synthetic tariff", honorarium_rub=5000),
                    VenuePhoto(
                        venue_id=venue.id, photo_url="https://example.invalid/photo",
                        photo_source_url="https://example.invalid/photo-source",
                        photo_rights_status="owned", rights_attested_at=current,
                        rights_attested_by_user_id=owner.id,
                    ),
                ])
                for hall_index, capacity in enumerate(capacities):
                    hall = VenueHall(venue_id=venue.id, name=f"Hall {hall_index}", capacity=capacity)
                    db.add(hall)
                    db.flush()
                    hall_ids.append(hall.id)
                    slot = AvailabilitySlot(
                        resource_type="hall", resource_id=hall.id,
                        starts_at=start, ends_at=end, status="open",
                    )
                    db.add(slot)
                    db.flush()
                    if capacity >= 120:
                        expected_loaded.add(slot.id)
                    if (index, hall_index) in ((0, 0), (2, 1)):
                        blocker = AvailabilitySlot(
                            resource_type="hall", resource_id=hall.id,
                            starts_at=start, ends_at=end, status="confirmed",
                        )
                        db.add(blocker)
                        db.flush()
                        if capacity >= 120:
                            expected_loaded.add(blocker.id)
                    for offset in range(30):
                        old = start - timedelta(days=90 + offset)
                        db.add(AvailabilitySlot(
                            resource_type="hall", resource_id=hall.id,
                            starts_at=old, ends_at=old + timedelta(hours=1), status="busy",
                        ))
            db.commit()

        selection = {"target_type": "venue", "ids": ",".join(ids)}
        with Session(engine) as db:
            count_only = compare_candidates(**selection, date=None, guest_count="120", db=db)
            assert count_only["guest_count"] == 120
            assert [column["guest_fit"] for column in count_only["columns"]] == [
                "recorded_fit", "unknown", "recorded_fit",
            ]
            assert [column["capacity"] for column in count_only["columns"]] == [120, 90, 120]
            legacy = compare_candidates(**selection, date=None, db=db)
            assert "guest_count" not in legacy and "guest_fit" not in legacy["detail_fields"]

        loaded = []

        def on_load(row, _context):
            loaded.append(row.id)

        snapshot_query = select(
            AvailabilitySlot.id, AvailabilitySlot.resource_id, AvailabilitySlot.status,
            AvailabilitySlot.starts_at, AvailabilitySlot.ends_at,
        ).order_by(AvailabilitySlot.id)
        for time_context in ({}, {"starts_at": start.isoformat(), "ends_at": end.isoformat()}):
            with Session(engine) as db:
                before = db.execute(snapshot_query).all()
                loaded.clear()
                event.listen(AvailabilitySlot, "load", on_load)
                try:
                    combined = compare_candidates(
                        **selection, date=selected, guest_count="120", db=db, **time_context,
                    )
                    assert [column["guest_fit"] for column in combined["columns"]] == [
                        "unknown", "unknown", "published_fit",
                    ]
                    assert "availability_on_date" not in combined["detail_fields"]
                    assert "availability_on_interval" not in combined["detail_fields"]
                    assert set(loaded) == expected_loaded and len(loaded) == 3
                    assert all(hall_id not in str(combined) for hall_id in hall_ids)
                finally:
                    event.remove(AvailabilitySlot, "load", on_load)
                assert db.execute(snapshot_query).all() == before
                assert db.query(Booking).count() == db.query(BookingHold).count() == 0
                assert not db.new and not db.dirty and not db.deleted
