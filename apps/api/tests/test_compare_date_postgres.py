"""Opt-in PostgreSQL integration of the compare-date candidate/blocker query."""

import os
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import event, select
from sqlalchemy.orm import Session

from alembic import command
from booker_api.models import (
    Artist,
    ArtistTariff,
    AvailabilitySlot,
    Booking,
    BookingHold,
    Organization,
    TeamMember,
    User,
)
from booker_api.routers.shortlists import MSK, _compare_day, compare_candidates
from tests.postgres_harness import isolated_postgres_schema


@pytest.mark.postgres_integration
def test_postgres_compare_date_bounded_cross_day_blockers():
    dsn = os.environ.get("TEST_POSTGRES_DSN")
    if not dsn:
        pytest.skip("Dedicated PostgreSQL fixture required")

    current = datetime.now(timezone.utc)
    selected = (current.astimezone(MSK).date() + timedelta(days=5)).isoformat()
    _, day_start, day_end = _compare_day(selected)
    assert day_start is not None and day_end is not None

    with isolated_postgres_schema(dsn) as (engine, config, _schema):
        command.upgrade(config, "head")
        with Session(engine) as db:
            owner = User(full_name="Synthetic PG compare owner", email="pg-compare@booker.test")
            org = Organization(name="Synthetic PG compare", kind="artist")
            db.add_all([owner, org])
            db.flush()
            db.add(TeamMember(user_id=owner.id, organization_id=org.id, role="owner"))
            artists = [
                Artist(
                    organization_id=org.id,
                    name=f"Synthetic PG artist {i}",
                    verified=True,
                    verified_status="approved",
                    publication_enabled=True,
                    media_url="https://example.invalid/media",
                    media_source_url="https://example.invalid/source",
                    media_rights_status="owned",
                    media_rights_attested_at=current,
                    media_rights_attested_by_user_id=owner.id,
                    calendar_confirmed_at=current,
                    calendar_confirmed_by_user_id=owner.id,
                    calendar_confirmed_through=current + timedelta(days=60),
                )
                for i in range(3)
            ]
            db.add_all(artists)
            db.flush()
            ids = [artist.id for artist in artists]
            first, second, third = ids
            db.add_all([
                ArtistTariff(artist_id=artist.id, title="Synthetic tariff", honorarium_rub=5000)
                for artist in artists
            ])

            def slot(resource_id, start, end, status, resource_type="artist"):
                return AvailabilitySlot(
                    resource_type=resource_type, resource_id=resource_id,
                    starts_at=start, ends_at=end, status=status,
                )

            candidates = [
                slot(resource, day_end - timedelta(hours=1), day_end + timedelta(hours=2), "open")
                for resource in (first, second)
            ]
            cross_day = slot(first, day_end, day_end + timedelta(hours=1), "held")
            # Third has publication evidence, but no open slot on the selected day.
            irrelevant = [
                slot(third, day_end + timedelta(days=2), day_end + timedelta(days=3), "open"),
                slot(third, day_end, day_end + timedelta(hours=1), "busy"),
                slot(second, day_end, day_end + timedelta(hours=1), "confirmed", "hall"),
                slot(second, day_end + timedelta(hours=2), day_end + timedelta(hours=3), "busy"),
            ]
            for resource in ids:
                for i in range(40):
                    start = day_start - timedelta(days=90 + i)
                    irrelevant.append(slot(
                        resource, start, start + timedelta(hours=1),
                        ("open", "busy", "held", "confirmed")[i % 4],
                    ))
            db.add_all([*candidates, cross_day, *irrelevant])
            db.flush()
            expected_loaded = {row.id for row in [*candidates, cross_day]}
            db.commit()

        loaded = []

        def on_load(row, _context):
            loaded.append(row.id)

        snapshot_query = select(
            AvailabilitySlot.id, AvailabilitySlot.resource_type, AvailabilitySlot.resource_id,
            AvailabilitySlot.starts_at, AvailabilitySlot.ends_at, AvailabilitySlot.status,
        ).order_by(AvailabilitySlot.id)
        with Session(engine) as db:
            before = db.execute(snapshot_query).all()
            event.listen(AvailabilitySlot, "load", on_load)
            try:
                dated = compare_candidates(
                    target_type="artist", ids=",".join(ids), date=selected, db=db,
                )
                assert dated["availability_date"] == selected
                assert [column["availability_on_date"] for column in dated["columns"]] == [
                    "unknown", "published_open", "unknown",
                ]
                assert set(loaded) == expected_loaded and len(loaded) == 3
                assert all(slot_id not in str(dated) for slot_id in expected_loaded)

                loaded.clear()
                legacy = compare_candidates(
                    target_type="artist", ids=",".join(ids), date=None, db=db,
                )
                assert "availability_date" not in legacy
                assert all("availability_on_date" not in column for column in legacy["columns"])
                dated.pop("availability_date")
                dated["detail_fields"].remove("availability_on_date")
                for column in dated["columns"]:
                    column.pop("availability_on_date")
                assert dated == legacy
                assert loaded == []

                beyond = compare_candidates(
                    target_type="artist", ids=",".join(ids),
                    date=(current.astimezone(MSK).date() + timedelta(days=80)).isoformat(), db=db,
                )
                assert all(column["availability_on_date"] == "unknown" for column in beyond["columns"])
                assert loaded == []
            finally:
                event.remove(AvailabilitySlot, "load", on_load)

            assert db.execute(snapshot_query).all() == before
            assert db.query(Booking).count() == db.query(BookingHold).count() == 0
            assert not db.new and not db.dirty and not db.deleted


        # The exact same real PostgreSQL fixture exercises the new interval CTE,
        # including its correlated buffer guard and explicit cross-midnight bounds.
        interval_start = day_end - timedelta(minutes=30)
        interval_end = day_end + timedelta(minutes=30)
        interval_args = {
            "target_type": "artist", "ids": ",".join(ids), "date": selected,
            "starts_at": interval_start.astimezone(MSK).isoformat(),
            "ends_at": interval_end.isoformat(),
        }
        loaded.clear()
        with Session(engine) as db:
            before = db.execute(snapshot_query).all()
            event.listen(AvailabilitySlot, "load", on_load)
            try:
                interval = compare_candidates(**interval_args, db=db)
                assert interval["availability_date"] == selected
                assert interval["availability_starts_at"] == interval_start.isoformat().replace(
                    "+00:00", "Z"
                )
                assert interval["availability_ends_at"] == interval_end.isoformat().replace(
                    "+00:00", "Z"
                )
                assert "availability_on_date" not in interval["detail_fields"]
                assert [column["availability_on_interval"] for column in interval["columns"]] == [
                    "unknown", "published_open", "unknown",
                ]
                assert set(loaded) == expected_loaded and len(loaded) == 3
            finally:
                event.remove(AvailabilitySlot, "load", on_load)
            assert db.execute(snapshot_query).all() == before
            assert not db.new and not db.dirty and not db.deleted

        with Session(engine) as db:
            # A positive before-buffer on the touching right boundary must not
            # become a positive signal just because raw timestamps do not overlap.
            db.add(AvailabilitySlot(
                resource_type="artist", resource_id=second,
                starts_at=day_end + timedelta(hours=2),
                ends_at=day_end + timedelta(hours=3),
                status="busy", buffer_before_min=30,
            ))
            db.commit()
        with Session(engine) as db:
            before = db.execute(snapshot_query).all()
            guarded = compare_candidates(**interval_args, db=db)
            assert [column["availability_on_interval"] for column in guarded["columns"]] == [
                "unknown", "unknown", "unknown",
            ]
            assert db.execute(snapshot_query).all() == before
            assert db.query(Booking).count() == db.query(BookingHold).count() == 0
            assert not db.new and not db.dirty and not db.deleted
