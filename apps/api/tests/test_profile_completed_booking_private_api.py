"""Private platform Finished-status aggregate, not verified performance experience."""

from datetime import datetime, timedelta, timezone

from sqlalchemy import event, select

from booker_api.models import AvailabilitySlot, Booking, TeamMember
from tests.conftest import auth_header, publish_artist, publish_venue, register
from tests.test_admin import _promote_admin
from tests.test_profile_completed_bookings import _populate
from tests.totp_helpers import TEST_TOTP_SECRET

FIELD = "completed_profile_booking_count"


def test_private_profile_completed_count_is_exact_and_public_projection_unchanged(client, engine):
    users = {
        role: register(client, f"profile-count-{role}@booker.test", role)
        for role in ("owner", "manager", "admin", "viewer", "outsider")
    }
    platform_admin = _promote_admin(
        client, "profile-count-platform@booker.test", totp=TEST_TOTP_SECRET
    )
    with client.app.state.SessionLocal() as db:
        _populate(db)
        db.add_all(
            TeamMember(organization_id=org_id, user_id=users[role]["user_id"], role=role)
            for org_id in ("a-org", "v-org")
            for role in ("owner", "manager", "admin", "viewer")
        )
        start = datetime.now(timezone.utc) + timedelta(days=45)
        db.add_all(
            AvailabilitySlot(
                resource_type=kind,
                resource_id=resource,
                starts_at=start,
                ends_at=start + timedelta(hours=4),
                status="open",
            )
            for kind, resource in (("artist", "a1"), ("hall", "h1"), ("hall", "h2"))
        )
        db.commit()
        snapshot_stmt = select(
            Booking.id, Booking.event_id, Booking.offer_id, Booking.slot_id, Booking.status
        ).order_by(Booking.id)
        before = db.execute(snapshot_stmt).all()

    publish_artist(client, users["owner"], "a1")
    publish_venue(client, users["owner"], "v1")

    queries = []

    def capture(_conn, _cursor, statement, _params, _context, _many):
        if "completed_profiles" in statement:
            queries.append(statement)

    def read(path, user=None, *, scoped=None):
        before_queries = len(queries)
        headers = auth_header(user["token"]) if user else {}
        if scoped is not None:
            headers["X-Booker-Org"] = scoped
        response = client.get(path, headers=headers)
        assert response.status_code == 200, response.text
        return response, len(queries) - before_queries

    event.listen(engine, "before_cursor_execute", capture)
    try:
        for prefix, ids, org, expected, legacy_facts in (
            (
                "artists",
                ("a1", "a2", "a3"),
                "a-org",
                (2, 1, 0),
                {
                    "deals": 9,
                    "reviews": 0,
                    "show_rating": False,
                    "note": "После десяти отзывов покажем среднюю оценку. Пока — только факты.",
                },
            ),
            (
                "venues",
                ("v1", "v2", "v3"),
                "v-org",
                (3, 1, 0),
                {
                    "reviews": 0,
                    "show_rating": False,
                    "note": "После десяти отзывов покажем среднюю оценку. Пока — только факты.",
                },
            ),
        ):
            path = f"/{prefix}/{ids[0]}"
            guest, count = read(path)
            assert count == 0
            public = guest.json()
            assert public["facts"] == legacy_facts
            if prefix == "artists":
                # Until a consented, sufficiently sampled, forward-only statistic exists,
                # the public API must not make up a response-time claim.
                assert "response" not in public["facts"]
            assert "authorization" in guest.headers["vary"].lower()
            for nonwriter in (users["viewer"], users["outsider"], platform_admin):
                response, count = read(path, nonwriter, scoped=org)
                assert count == 0 and response.json()["facts"] == legacy_facts
                if nonwriter is users["outsider"]:
                    assert response.json() == public
                else:
                    # Viewer and stepped-up standalone admin keep their old private preview,
                    # but do not inherit the new aggregate.
                    assert "publication_enabled" in response.json()

            for writer in (users["owner"], users["manager"], users["admin"]):
                for profile_id, completed in zip(ids, expected):
                    response, count = read(f"/{prefix}/{profile_id}", writer)
                    assert count == 1
                    assert response.json()["facts"][FIELD] == completed
                    assert response.headers["cache-control"] == "private, no-store"
                    assert "authorization" in response.headers["vary"].lower()
                    assert set(response.json()["facts"]) == set(legacy_facts) | {FIELD}
                    if prefix == "artists":
                        assert response.json()["facts"]["deals"] == 9

            # Unpublished sibling private reads never open the public gate.
            assert client.get(f"/{prefix}/{ids[1]}").status_code == 404
            assert client.get(f"/{prefix}/{ids[2]}").status_code == 404
            after, count = read(path)
            assert count == 0 and after.json() == public
    finally:
        event.remove(engine, "before_cursor_execute", capture)

    with client.app.state.SessionLocal() as db:
        assert db.execute(snapshot_stmt).all() == before
