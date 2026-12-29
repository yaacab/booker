"""E10: atomic multi-hall (multi-booking) hold — no partial capture."""

from datetime import UTC, datetime, timedelta

import pytest

from booker_api.models import AvailabilitySlot, Booking, BookingHold
from tests.conftest import auth_header, publish_venue, register
from tests.test_offers import ack_both


def _setup_two_hall_package(client, *, event_date=None):
    customer = register(client, "c-mh@booker.test", "Клиент")
    owner = register(client, "o-mh@booker.test", "Площадка")
    cust_org = client.post(
        "/orgs",
        json={"name": "Заказчик MH", "kind": "customer"},
        headers=auth_header(customer["token"]),
    ).json()
    venue_org = client.post(
        "/orgs",
        json={"name": "Площадка MH", "kind": "venue"},
        headers=auth_header(owner["token"]),
    ).json()
    venue = client.post(
        "/venues",
        json={"organization_id": venue_org["id"], "name": "Два зала", "city": "Москва", "capacity": 200},
        headers=auth_header(owner["token"]),
    ).json()
    hall_a = venue["hall_id"]
    hall_b = client.post(
        f"/venues/{venue['id']}/halls",
        json={"name": "Зал B", "capacity": 80},
        headers=auth_header(owner["token"]),
    ).json()["id"]

    starts_at = (datetime.now(UTC) + timedelta(days=7)).replace(
        hour=18, minute=0, second=0, microsecond=0
    )
    ends_at = starts_at + timedelta(hours=4)
    slots = []
    for hall_id in (hall_a, hall_b):
        slot = client.post(
            "/slots",
            json={
                "resource_type": "hall",
                "resource_id": hall_id,
                "starts_at": starts_at.isoformat(),
                "ends_at": ends_at.isoformat(),
            },
            headers=auth_header(owner["token"]),
        ).json()
        slots.append(slot)

    publish_venue(client, owner, venue["id"])

    event = client.post(
        "/events",
        json={
            "organization_id": cust_org["id"],
            "title": "Два зала обязательны",
            "event_date": (event_date or starts_at).isoformat(),
            "guest_count": 150,
            "budget_rub": 400000,
        },
        headers=auth_header(customer["token"]),
    ).json()

    booking_ids = []
    offers = []
    for hall_id, slot in zip((hall_a, hall_b), slots, strict=True):
        req_res = client.post(
            f"/events/{event['id']}/requests",
            json={"resource_type": "hall", "resource_id": hall_id},
            headers=auth_header(customer["token"]),
        )
        assert req_res.status_code == 200, req_res.text
        req = req_res.json()
        offer = client.post(
            f"/requests/{req['id']}/offers",
            json={"honorarium_rub": 50000, "slot_id": slot["id"], "terms": "зал"},
            headers=auth_header(owner["token"]),
        )
        assert offer.status_code == 200, offer.text
        data = offer.json()
        offers.append(data)
        booking_ids.append(data["booking_id"])
        ack_both(
            client,
            {
                "offer": data,
                "owner": owner,
                "customer": customer,
            },
        )

    return {
        "customer": customer,
        "cust_org": cust_org,
        "owner": owner,
        "event": event,
        "slots": slots,
        "booking_ids": booking_ids,
        "offers": offers,
        "hall_a": hall_a,
        "hall_b": hall_b,
    }


def test_atomic_multi_hall_hold_succeeds(client):
    ctx = _setup_two_hall_package(client)
    res = client.post(
        f"/events/{ctx['event']['id']}/holds/atomic",
        json={"booking_ids": ctx["booking_ids"]},
        headers=auth_header(ctx["customer"]["token"]),
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["ok"] is True
    assert len(body["holds"]) == 2
    for slot in ctx["slots"]:
        # re-fetch via deal room / slot status through public hall is heavy; check booking status
        pass
    for bid in ctx["booking_ids"]:
        room = client.get(
            f"/deal-room/{bid}",
            headers=auth_header(ctx["customer"]["token"]),
        ).json()
        assert room["status"] == "DateHeld"


def test_atomic_multi_hall_no_partial_on_conflict(client):
    """E10: if one hall slot in the set is busy, none of the package is captured."""
    ctx = _setup_two_hall_package(client)
    SessionLocal = client.app.state.SessionLocal
    db = SessionLocal()
    try:
        slot_b = db.get(AvailabilitySlot, ctx["slots"][1]["id"])
        assert slot_b is not None
        slot_b.status = "held"
        db.commit()
    finally:
        db.close()

    conflict = client.post(
        f"/events/{ctx['event']['id']}/holds/atomic",
        json={"booking_ids": ctx["booking_ids"]},
        headers=auth_header(ctx["customer"]["token"]),
    )
    assert conflict.status_code == 409, conflict.text

    for bid in ctx["booking_ids"]:
        room = client.get(
            f"/deal-room/{bid}",
            headers=auth_header(ctx["customer"]["token"]),
        ).json()
        assert room["status"] == "Negotiation"

    db = SessionLocal()
    try:
        slot_a = db.get(AvailabilitySlot, ctx["slots"][0]["id"])
        assert slot_a is not None
        assert slot_a.status == "open"
    finally:
        db.close()


def test_atomic_multi_hall_hold_rejects_viewer_and_outsider_without_partial_capture(client):
    ctx = _setup_two_hall_package(client)
    viewer = register(client, "viewer-mh@booker.test", "Viewer")
    outsider = register(client, "outsider-mh@booker.test", "Outsider")
    customer_headers = auth_header(ctx["customer"]["token"])
    assert client.post(
        f"/orgs/{ctx['cust_org']['id']}/members",
        json={"user_id": viewer["user_id"], "role": "viewer"},
        headers=customer_headers,
    ).status_code == 200
    path = f"/events/{ctx['event']['id']}/holds/atomic"
    for user in (viewer, outsider):
        denied = client.post(
            path, json={"booking_ids": ctx["booking_ids"]},
            headers=auth_header(user["token"]),
        )
        assert denied.status_code == 403, denied.text
    for booking_id in ctx["booking_ids"]:
        room = client.get(f"/deal-room/{booking_id}", headers=customer_headers)
        assert room.status_code == 200
        assert room.json()["status"] == "Negotiation"


@pytest.mark.parametrize("atomic", [False, True])
def test_past_event_cannot_claim_future_halls(client, SessionLocal, monkeypatch, atomic):
    current = datetime.now(UTC).replace(hour=21, minute=1, second=0, microsecond=0)
    monkeypatch.setattr("booker_api.routers.deals.now", lambda: current)
    ctx = _setup_two_hall_package(client, event_date=current - timedelta(minutes=2))
    headers = auth_header(ctx["customer"]["token"])
    event_id = ctx["event"]["id"]
    assert client.get(f"/events/{event_id}", headers=headers).status_code == 200
    if atomic:
        response = client.post(
            f"/events/{event_id}/holds/atomic",
            json={"booking_ids": ctx["booking_ids"]},
            headers=headers,
        )
    else:
        response = client.post(f"/bookings/{ctx['booking_ids'][0]}/hold", headers=headers)

    assert response.status_code == 409, response.text
    assert response.json()["detail"] == "Дата события уже прошла"
    with SessionLocal() as db:
        assert db.query(BookingHold).count() == 0
        for bid in ctx["booking_ids"]:
            booking = db.get(Booking, bid)
            assert booking.status == "Negotiation"
            assert db.get(AvailabilitySlot, booking.slot_id).status == "open"


def test_today_event_can_hold_future_halls_on_a_different_day(client, monkeypatch):
    # 00:01 Moscow time, still the previous day in UTC.
    current = datetime.now(UTC).replace(hour=21, minute=1, second=0, microsecond=0)
    monkeypatch.setattr("booker_api.routers.deals.now", lambda: current)
    ctx = _setup_two_hall_package(client, event_date=current - timedelta(minutes=1))
    response = client.post(
        f"/events/{ctx['event']['id']}/holds/atomic",
        json={"booking_ids": ctx["booking_ids"]},
        headers=auth_header(ctx["customer"]["token"]),
    )
    assert response.status_code == 200, response.text
    assert [hold["status"] for hold in response.json()["holds"]] == ["DateHeld", "DateHeld"]
