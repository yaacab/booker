"""Hold exclusivity on the same slot — only one booking must win."""

import time

from sqlalchemy import update

from booker_api.models import Booking, BookingHold
from tests.conftest import auth_header, register
from tests.test_offers import ack_both, setup_negotiation


def setup_same_slot_negotiations(client, suffix: str):
    ctx = setup_negotiation(client)
    ack_both(client, ctx)

    customer2 = register(client, f"c-race2-{suffix}@booker.test", "Клиент2")
    client.post(
        f"/orgs/{ctx['cust_org']['id']}/members",
        json={"user_id": customer2["user_id"], "role": "manager"},
        headers=auth_header(ctx["customer"]["token"]),
    )
    first_event = client.get(
        f"/events/{ctx['event']['id']}", headers=auth_header(ctx["customer"]["token"])
    )
    assert first_event.status_code == 200
    event2 = client.post(
        "/events",
        json={
            "organization_id": ctx["cust_org"]["id"],
            "title": "Другой корпоратив",
            "event_date": first_event.json()["event_date"],
            "guest_count": 60,
            "budget_rub": 150000,
        },
        headers=auth_header(customer2["token"]),
    ).json()
    req2 = client.post(
        f"/events/{event2['id']}/requests",
        json={"resource_type": "artist", "resource_id": ctx["artist"]["id"]},
        headers=auth_header(customer2["token"]),
    ).json()
    offer2 = client.post(
        f"/requests/{req2['id']}/offers",
        json={"honorarium_rub": 95000, "slot_id": ctx["slot"]["id"], "terms": "race"},
        headers=auth_header(ctx["owner"]["token"]),
    )
    assert offer2.status_code == 200, offer2.text
    data = offer2.json()
    client.post(
        f"/offers/{data['id']}/ack",
        json={"side": "supplier", "quote_id": data["version"]["quote_id"]},
        headers=auth_header(ctx["owner"]["token"]),
    )
    ack = client.post(
        f"/offers/{data['id']}/ack",
        json={"side": "customer", "quote_id": data["version"]["quote_id"]},
        headers=auth_header(customer2["token"]),
    )
    assert ack.status_code == 200
    return {**ctx, "customer2": customer2, "booking_id_2": data["booking_id"]}


def test_concurrent_hold_same_slot_only_one_succeeds(client):
    """SQLite test client is not reliable for true thread races; verify exclusivity instead."""
    suffix = str(time.time_ns())
    ctx = setup_same_slot_negotiations(client, suffix)

    first = client.post(
        f"/bookings/{ctx['booking_id']}/hold",
        headers=auth_header(ctx["customer"]["token"]),
    )
    second = client.post(
        f"/bookings/{ctx['booking_id_2']}/hold",
        headers=auth_header(ctx["customer2"]["token"]),
    )

    assert sorted([first.status_code, second.status_code]) == [200, 409], (
        f"unexpected status codes: {[first.status_code, second.status_code]}"
    )

    SessionLocal = client.app.state.SessionLocal
    db = SessionLocal()
    try:
        active = db.query(BookingHold).filter(BookingHold.status == "active").all()
        assert len(active) == 1
    finally:
        db.close()


def test_hold_rechecks_booking_changed_after_authorization(client, monkeypatch):
    from booker_api.routers import deals

    ctx = setup_negotiation(client)
    ack_both(client, ctx)
    booking_id = ctx["booking_id"]
    expire = deals.expire_holds

    def close_before_expiry(db):
        # Simulate another writer closing the booking after the initial access check.
        db.execute(
            update(Booking)
            .where(Booking.id == booking_id)
            .values(status="Cancelled")
            .execution_options(synchronize_session=False)
        )
        return expire(db)

    monkeypatch.setattr(deals, "expire_holds", close_before_expiry)
    response = client.post(
        f"/bookings/{booking_id}/hold", headers=auth_header(ctx["customer"]["token"])
    )
    assert response.status_code == 409, response.text
    with client.app.state.SessionLocal() as db:
        assert db.query(BookingHold).count() == 0
