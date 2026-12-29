"""Venue slot IDs must identify the actual visible hall despite duplicate names."""

from datetime import timedelta

from booker_api.models import AvailabilitySlot
from booker_api.security import now
from tests.conftest import auth_header, publish_venue, register


def test_venue_slot_hall_ids_preserve_public_mask_and_owner_calendar(client, SessionLocal):
    owner = register(client, "hall-id-owner@booker.test")
    outsider = register(client, "hall-id-outsider@booker.test")
    headers = auth_header(owner["token"])
    org = client.post("/orgs", json={"name": "Test venue", "kind": "venue"}, headers=headers)
    assert org.status_code == 200
    created = client.post(
        "/venues",
        json={"organization_id": org.json()["id"], "name": "Same-name halls", "capacity": 80},
        headers=headers,
    )
    assert created.status_code == 200
    venue = created.json()
    second = client.post(
        f"/venues/{venue['id']}/halls",
        json={"name": "Основной зал", "capacity": 90},
        headers=headers,
    )
    assert second.status_code == 200
    first_id, second_id = venue["hall_id"], second.json()["id"]
    assert first_id != second_id
    path = f"/venues/{venue['id']}"
    assert client.get(path).status_code == 404
    assert client.get(path, headers=auth_header(outsider["token"])).status_code == 404

    starts = (now() + timedelta(days=10)).replace(microsecond=0)

    def add_slot(hall_id, start):
        response = client.post(
            "/slots",
            json={
                "resource_type": "hall", "resource_id": hall_id,
                "starts_at": start.isoformat(),
                "ends_at": (start + timedelta(hours=4)).isoformat(),
            },
            headers=headers,
        )
        assert response.status_code == 200, response.text
        return response.json()["id"]

    first = add_slot(first_id, starts)
    second_open = add_slot(second_id, starts)
    masked = add_slot(first_id, starts + timedelta(days=1))
    publish_venue(client, owner, venue["id"])
    with SessionLocal() as db:
        busy = AvailabilitySlot(
            resource_type="hall", resource_id=first_id,
            starts_at=starts + timedelta(days=1, hours=1),
            ends_at=starts + timedelta(days=1, hours=2),
            status="busy", external_uid="ical:private-event-marker",
        )
        db.add(busy)
        db.flush()
        busy_id = busy.id
        db.commit()

    def check_payload(response, expected):
        assert response.status_code == 200, response.text
        payload = response.json()
        assert {h["id"] for h in payload["halls"]} == {first_id, second_id}
        assert {h["name"] for h in payload["halls"]} == {"Основной зал"}
        slots = payload["slots"]
        assert len(slots) == len(expected)
        assert {s["id"]: (s["hall_id"], s["status"]) for s in slots} == expected
        assert {s["hall"] for s in slots} == {"Основной зал"}
        assert "private-event-marker" not in response.text

    public = {first: (first_id, "open"), second_open: (second_id, "open")}
    check_payload(client.get(path), public)
    check_payload(client.get(path, headers=auth_header(outsider["token"])), public)
    check_payload(
        client.get(path, headers=headers),
        {**public, masked: (first_id, "open"), busy_id: (first_id, "busy")},
    )


def test_artist_slot_payload_remains_without_hall_fields(client):
    owner = register(client, "hall-id-artist@booker.test")
    headers = auth_header(owner["token"])
    org = client.post("/orgs", json={"name": "Test artist", "kind": "artist"}, headers=headers)
    assert org.status_code == 200
    artist = client.post(
        "/artists",
        json={"organization_id": org.json()["id"], "name": "Test artist", "category": "dj"},
        headers=headers,
    )
    assert artist.status_code == 200
    starts = (now() + timedelta(days=10)).replace(microsecond=0)
    slot = client.post(
        "/slots",
        json={"resource_type": "artist", "resource_id": artist.json()["id"],
              "starts_at": starts.isoformat(), "ends_at": (starts + timedelta(hours=4)).isoformat()},
        headers=headers,
    )
    assert slot.status_code == 200
    response = client.get(f"/artists/{artist.json()['id']}", headers=headers)
    assert response.status_code == 200
    payload, = response.json()["slots"]
    assert payload["id"] == slot.json()["id"]
    assert "hall" not in payload and "hall_id" not in payload
