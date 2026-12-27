"""Synthetic resource-level Completed booking counts; no HTTP routes or external providers."""

import os
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import event
from sqlalchemy.orm import Session

from booker_api.models import (
    Artist,
    AvailabilitySlot,
    Booking,
    Event,
    Offer,
    OfferVersion,
    Organization,
    Request,
    Venue,
    VenueHall,
)
from booker_api.profile_completed_bookings import profile_completed_booking_counts


def _populate(db):
    def add(*rows):
        db.add_all(rows)
        db.flush()

    add(
        *(
            Organization(id=org, name=org, kind=kind)
            for org, kind in [
                ("a-org", "artist"),
                ("other-a-org", "artist"),
                ("v-org", "venue"),
                ("other-v-org", "venue"),
                ("customer", "customer"),
            ]
        )
    )
    add(
        Artist(id="a1", organization_id="a-org", name="A"),
        Artist(id="a2", organization_id="a-org", name="B"),
        Artist(id="a3", organization_id="a-org", name="C"),
        Artist(id="a4", organization_id="other-a-org", name="D"),
        Venue(id="v1", organization_id="v-org", name="V1"),
        Venue(id="v2", organization_id="v-org", name="V2"),
        Venue(id="v3", organization_id="v-org", name="V3"),
        Venue(id="v4", organization_id="other-v-org", name="V4"),
    )
    add(
        *(
            VenueHall(id=hall, venue_id=venue, name=hall)
            for hall, venue in [
                ("h1", "v1"),
                ("h2", "v1"),
                ("h3", "v2"),
                ("h4", "v4"),
            ]
        )
    )
    start = datetime(2025, 1, 1, tzinfo=timezone.utc)
    add(
        Event(id="e", organization_id="customer", title="E", event_date=start),
        Event(id="other-e", organization_id="customer", title="Other E", event_date=start),
    )

    def booking(
        key,
        kind,
        resource,
        org,
        slot_kind,
        slot_resource,
        *,
        status="Completed",
        booking_event="e",
        request_event="e",
        versions=False,
    ):
        add(
            Request(
                id=f"r-{key}",
                resource_type=kind,
                resource_id=resource,
                supplier_org_id=org,
                event_id=request_event,
            ),
            AvailabilitySlot(
                id=f"s-{key}",
                resource_type=slot_kind,
                resource_id=slot_resource,
                starts_at=start,
                ends_at=start + timedelta(hours=1),
                status="confirmed",
            ),
        )
        add(Offer(id=f"o-{key}", request_id=f"r-{key}"))
        if versions:
            add(
                *(
                    OfferVersion(
                        id=f"ver-{key}-{i}",
                        offer_id=f"o-{key}",
                        honorarium_rub=100,
                        commission_rate=0,
                        commission_rub=0,
                        total_rub=100,
                    )
                    for i in (1, 2)
                )
            )
        add(
            Booking(
                id=f"b-{key}",
                event_id=booking_event,
                offer_id=f"o-{key}",
                slot_id=f"s-{key}",
                status=status,
                accepted_offer_version_id=f"ver-{key}-2" if versions else None,
            )
        )

    # Same event legitimately has distinct Completed bookings; offer revisions do not multiply them.
    booking("a-good-1", "artist", "a1", "a-org", "artist", "a1", versions=True)
    booking("a-good-2", "artist", "a1", "a-org", "artist", "a1")
    booking("a-peer", "artist", "a2", "a-org", "artist", "a2")
    booking("a-foreign", "artist", "a4", "other-a-org", "artist", "a4")
    for n, status in enumerate(
        ("Negotiation", "Confirmed", "InProgress", "Cancelled", "Dispute", "completed")
    ):
        booking(f"a-status-{n}", "artist", "a1", "a-org", "artist", "a1", status=status)
    booking("a-bad-org", "artist", "a1", "other-a-org", "artist", "a1")
    booking("a-bad-type", "service", "a1", "a-org", "artist", "a1")
    booking("a-bad-slot-kind", "artist", "a1", "a-org", "hall", "a1")
    booking("a-bad-slot-id", "artist", "a1", "a-org", "artist", "a2")
    booking("a-bad-event", "artist", "a1", "a-org", "artist", "a1", booking_event="other-e")

    booking("v-direct", "venue", "v1", "v-org", "hall", "h1", versions=True)
    booking("v-hall-1", "hall", "h1", "v-org", "hall", "h1")
    booking("v-hall-2", "hall", "h2", "v-org", "hall", "h2")
    booking("v-peer", "venue", "v2", "v-org", "hall", "h3")
    booking("v-foreign", "hall", "h4", "other-v-org", "hall", "h4")
    booking("v-bad-org", "venue", "v1", "other-v-org", "hall", "h1")
    booking("v-wrong-venue", "venue", "v1", "v-org", "hall", "h3")
    booking("v-foreign-hall", "venue", "v1", "v-org", "hall", "h4")
    booking("v-hall-bad-scope", "hall", "h4", "v-org", "hall", "h4")
    booking("v-wrong-hall", "hall", "h1", "v-org", "hall", "h2")
    booking("v-bad-slot-kind", "venue", "v1", "v-org", "artist", "h1")
    booking("v-unknown-type", "something", "v1", "v-org", "hall", "h1")
    booking("v-missing-hall", "hall", "deleted-hall", "v-org", "hall", "deleted-hall")
    booking("v-missing-own-hall", "venue", "v1", "v-org", "hall", "deleted-hall")
    booking("v-bad-event", "venue", "v1", "v-org", "hall", "h1", request_event="other-e")
    booking("v-not-completed", "hall", "h2", "v-org", "hall", "h2", status="InProgress")
    db.commit()


def _assert_counts(db):
    statements = []
    loaded = []

    def capture(_conn, _cursor, statement, _params, _context, _many):
        statements.append(statement)

    def record(_db, obj):
        loaded.append(obj)

    engine = db.get_bind()
    event.listen(engine, "before_cursor_execute", capture)
    event.listen(db, "loaded_as_persistent", record)
    try:
        assert profile_completed_booking_counts(
            db, "artist", {"a1": "a-org", "a2": "a-org", "a3": "a-org", "a4": "other-a-org"}
        ) == {
            "a1": 2,
            "a2": 1,
            "a3": 0,
            "a4": 1,
        }
        assert len(statements) == 1
        statements.clear()
        assert profile_completed_booking_counts(
            db, "venue", {"v1": "v-org", "v2": "v-org", "v3": "v-org", "v4": "other-v-org"}
        ) == {
            "v1": 3,
            "v2": 1,
            "v3": 0,
            "v4": 1,
        }
        assert 1 <= len(statements) <= 2
        statements.clear()
        assert (
            profile_completed_booking_counts(
                db, "artist", {"a1": "other-a-org", "missing": "a-org", "v1": "v-org"}
            )
            == {}
        )
        assert (
            profile_completed_booking_counts(
                db, "venue", {"v1": "other-v-org", "missing": "v-org", "a1": "a-org"}
            )
            == {}
        )
        assert not loaded
        assert all(sql.lstrip().upper().startswith(("SELECT", "WITH")) for sql in statements)
        assert not db.new and not db.dirty and not db.deleted
    finally:
        event.remove(engine, "before_cursor_execute", capture)
        event.remove(db, "loaded_as_persistent", record)


def test_sqlite_completed_profiles_exact_current_scope_and_bounded_aggregate(SessionLocal):
    with SessionLocal() as db:
        _populate(db)
        _assert_counts(db)


def test_empty_and_invalid_batch_do_not_query_or_flush_pending_writes(engine):
    with Session(engine, autoflush=True) as db:
        db.add(Organization(id="pending", name="Pending", kind="artist"))
        statements = []

        def capture(_conn, _cursor, statement, _params, _context, _many):
            statements.append(statement)

        event.listen(db.get_bind(), "before_cursor_execute", capture)
        try:
            assert profile_completed_booking_counts(db, "artist", {}) == {}
            for role, profiles in [
                ("service", {"a": "b"}),
                ("artist", {str(i): "org" for i in range(5)}),
            ]:
                with pytest.raises(ValueError):
                    profile_completed_booking_counts(db, role, profiles)
            assert statements == []
            assert profile_completed_booking_counts(db, "artist", {"a": "pending"}) == {}
            assert len(statements) == 1 and "INSERT" not in statements[0].upper()
            assert len(db.new) == 1
        finally:
            event.remove(db.get_bind(), "before_cursor_execute", capture)
            db.rollback()


@pytest.mark.postgres_integration
def test_postgres_completed_profiles_exact_current_scope_and_bounded_aggregate():
    dsn = os.environ.get("TEST_POSTGRES_DSN")
    if not dsn:
        pytest.skip("Dedicated PostgreSQL fixture required")
    from alembic import command
    from tests.postgres_harness import isolated_postgres_schema

    with isolated_postgres_schema(dsn) as (engine, config, _schema):
        command.upgrade(config, "head")
        with Session(engine) as db:
            _populate(db)
            _assert_counts(db)
