from tests.conftest import auth_header
from tests.test_offers import setup_negotiation


def test_own_event_facts_follow_current_offer_and_actual_empty_state(client):
    ctx = setup_negotiation(client)
    customer = auth_header(ctx["customer"]["token"])
    supplier = auth_header(ctx["owner"]["token"])
    notes = "Формат: частный праздник; райдер:звук,свет; пожелания:монтаж; до 18:00"
    event_date = client.get(f"/events/{ctx['event']['id']}", headers=customer).json()["event_date"]
    body = {
        "organization_id": ctx["cust_org"]["id"],
        "title": "Юбилей · Северная терраса",
        "event_date": event_date,
        "guest_count": 80,
        "budget_rub": 200000,
        "requirements": [{"category_code": code, "qty": 1} for code in ("dj", "host", "venue")],
        "notes": notes,
    }
    created = client.post("/events", json=body, headers=customer)
    assert created.status_code == 200, created.text
    event = created.json()
    dj = next(row for row in event["requirements"] if row["category_code"] == "dj")
    requested = client.post(
        f"/events/{event['id']}/requests",
        json={"resource_type": "artist", "resource_id": ctx["artist"]["id"], "requirement_id": dj["id"]},
        headers=customer,
    )
    assert requested.status_code == 200, requested.text
    request_id = requested.json()["id"]

    def read():
        result = client.get(f"/events/{event['id']}", headers=customer)
        assert result.status_code == 200, result.text
        detail = result.json()
        assert detail["budget_rub"] == body["budget_rub"]
        assert detail["notes"] == notes
        assert [row["category_code"] for row in detail["requirements"]] == ["dj", "host", "venue"]
        assert len(detail["requests"]) == 1
        row = detail["requests"][0]
        assert row["id"] == request_id
        assert row["resource_name"] == "DJ Nova"
        return row

    assert read()["offer_total_rub"] is None
    offered = client.post(
        f"/requests/{request_id}/offers",
        json={"honorarium_rub": 90000, "slot_id": ctx["slot"]["id"]},
        headers=supplier,
    )
    assert offered.status_code == 200, offered.text
    offer = offered.json()
    assert offer["version"]["total_rub"] > 90000  # second booking includes commission
    row = read()
    assert row["offer_total_rub"] == offer["version"]["total_rub"]
    assert row["quote_id"] == offer["version"]["quote_id"]
    updated = client.post(
        f"/offers/{offer['id']}/versions",
        json={"honorarium_rub": 210000, "terms": "Новые условия"},
        headers=supplier,
    )
    assert updated.status_code == 200, updated.text
    latest = updated.json()
    row = read()
    room = client.get(f"/deal-room/{offer['booking_id']}", headers=customer).json()
    assert row["quote_id"] == latest["quote_id"] == room["quote"]["quote_id"]
    assert row["offer_total_rub"] == latest["total_rub"] == room["quote"]["total_rub"]
    cancelled = client.post(f"/bookings/{offer['booking_id']}/cancel", json={}, headers=customer)
    assert cancelled.status_code == 200, cancelled.text
    row = read()
    assert row["booking_status"] == "Cancelled"
    assert row["offer_total_rub"] is None

    empty = client.post(
        "/events",
        json={"organization_id": body["organization_id"], "title": "Без лимита", "event_date": body["event_date"]},
        headers=customer,
    )
    assert empty.status_code == 200, empty.text
    detail = client.get(f"/events/{empty.json()['id']}", headers=customer).json()
    assert detail["budget_rub"] is None
    assert detail["notes"] == ""
    assert detail["requests"] == []
