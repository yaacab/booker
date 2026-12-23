from datetime import UTC, datetime, timedelta

from tests.conftest import auth_header, publish_artist, register


def _future_midnight():
    return (datetime.now(UTC) + timedelta(days=7)).replace(
        hour=0, minute=0, second=0, microsecond=0
    )


def _artist_ctx(client):
    owner = register(client, "vacation@booker.test", "Vacation")
    org = client.post(
        "/orgs",
        json={"name": "DJ Org", "kind": "artist"},
        headers=auth_header(owner["token"]),
    ).json()
    artist = client.post(
        "/artists",
        json={"organization_id": org["id"], "name": "DJ Away", "category": "dj"},
        headers=auth_header(owner["token"]),
    ).json()
    return owner, org, artist


def test_vacation_status_empty(client):
    owner, org, artist = _artist_ctx(client)
    res = client.get(
        f"/organizations/{org['id']}/vacation",
        headers=auth_header(owner["token"]),
    )
    assert res.status_code == 200
    items = res.json()["items"]
    assert len(items) == 1
    assert items[0]["resource_id"] == artist["id"]
    assert items[0]["active"] is False


def test_vacation_creates_busy_and_hides_from_search(client):
    vacation_start = _future_midnight()
    owner, org, artist = _artist_ctx(client)
    headers = auth_header(owner["token"])
    open_slot = client.post(
        "/slots",
        json={
            "resource_type": "artist",
            "resource_id": artist["id"],
            "starts_at": (vacation_start + timedelta(hours=18)).isoformat(),
            "ends_at": (vacation_start + timedelta(hours=22)).isoformat(),
        },
        headers=headers,
    )
    assert open_slot.status_code == 200
    publish_artist(client, owner, artist["id"])

    res = client.post(
        "/calendar/vacation",
        json={
            "organization_id": org["id"],
            "resource_type": "artist",
            "resource_id": artist["id"],
            "starts_at": vacation_start.isoformat(),
            "ends_at": (vacation_start + timedelta(days=10)).isoformat(),
        },
        headers=headers,
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["overlaid_open"] >= 1
    assert body["removed_open"] == body["overlaid_open"]

    public = client.get(f"/artists/{artist['id']}").json()
    assert all(slot["status"] == "open" for slot in public["slots"])
    page = client.get(f"/artists/{artist['id']}", headers=headers).json()
    vacation_slots = [s for s in page["slots"] if s.get("busy_source") == "vacation"]
    assert len(vacation_slots) == 1
    assert vacation_slots[0]["status"] == "busy"
    assert any(s["status"] == "open" for s in page["slots"])

    missing = client.get(
        "/catalog/search",
        params={"city": "Москва", "category": "dj", "date": (vacation_start + timedelta(hours=12)).isoformat()},
    )
    assert missing.json()["items"] == []

    status = client.get(f"/organizations/{org['id']}/vacation", headers=headers).json()
    assert status["items"][0]["active"] is True


def test_vacation_clear_restores_search_via_overlay(client):
    vacation_start = _future_midnight()
    owner, org, artist = _artist_ctx(client)
    headers = auth_header(owner["token"])
    assert (
        client.post(
            "/slots",
            json={
                "resource_type": "artist",
                "resource_id": artist["id"],
                "starts_at": (vacation_start + timedelta(days=4, hours=18)).isoformat(),
                "ends_at": (vacation_start + timedelta(days=4, hours=22)).isoformat(),
            },
            headers=headers,
        ).status_code
        == 200
    )
    publish_artist(client, owner, artist["id"])
    assert (
        client.post(
            "/calendar/vacation",
            json={
                "organization_id": org["id"],
                "resource_type": "artist",
                "resource_id": artist["id"],
                "starts_at": vacation_start.isoformat(),
                "ends_at": (vacation_start + timedelta(days=14)).isoformat(),
            },
            headers=headers,
        ).status_code
        == 200
    )
    masked = client.get(
        "/catalog/search",
        params={"city": "Москва", "category": "dj", "date": (vacation_start + timedelta(days=4, hours=12)).isoformat()},
    )
    assert masked.json()["items"] == []

    cleared = client.request(
        "DELETE",
        "/calendar/vacation",
        json={
            "organization_id": org["id"],
            "resource_type": "artist",
            "resource_id": artist["id"],
        },
        headers=headers,
    )
    assert cleared.status_code == 200
    assert cleared.json()["cleared"] is True

    page = client.get(f"/artists/{artist['id']}", headers=headers).json()
    assert not any(s.get("busy_source") == "vacation" for s in page["slots"])
    assert any(s["status"] == "open" for s in page["slots"])

    found = client.get(
        "/catalog/search",
        params={"city": "Москва", "category": "dj", "date": (vacation_start + timedelta(days=4, hours=12)).isoformat()},
    )
    assert len(found.json()["items"]) == 1

    status = client.get(f"/organizations/{org['id']}/vacation", headers=headers).json()
    assert status["items"][0]["active"] is False


def test_vacation_clear(client):
    vacation_start = _future_midnight()
    owner, org, artist = _artist_ctx(client)
    headers = auth_header(owner["token"])
    payload = {
        "organization_id": org["id"],
        "resource_type": "artist",
        "resource_id": artist["id"],
        "starts_at": vacation_start.isoformat(),
        "ends_at": (vacation_start + timedelta(days=14)).isoformat(),
    }
    created = client.post("/calendar/vacation", json=payload, headers=headers)
    assert created.status_code == 200

    cleared = client.request(
        "DELETE",
        "/calendar/vacation",
        json={
            "organization_id": org["id"],
            "resource_type": "artist",
            "resource_id": artist["id"],
        },
        headers=headers,
    )
    assert cleared.status_code == 200
    assert cleared.json()["cleared"] is True

    page = client.get(f"/artists/{artist['id']}", headers=headers).json()
    assert not any(s.get("busy_source") == "vacation" for s in page["slots"])

    status = client.get(f"/organizations/{org['id']}/vacation", headers=headers).json()
    assert status["items"][0]["active"] is False


def test_vacation_requires_writer(client):
    vacation_start = _future_midnight()
    owner, org, artist = _artist_ctx(client)
    viewer = register(client, "vacation-viewer@booker.test", "Viewer")
    client.post(
        f"/orgs/{org['id']}/members",
        json={"user_id": viewer["user_id"], "role": "viewer"},
        headers=auth_header(owner["token"]),
    )
    res = client.post(
        "/calendar/vacation",
        json={
            "organization_id": org["id"],
            "resource_type": "artist",
            "resource_id": artist["id"],
            "starts_at": vacation_start.isoformat(),
            "ends_at": (vacation_start + timedelta(days=14)).isoformat(),
        },
        headers=auth_header(viewer["token"]),
    )
    assert res.status_code == 403


def test_calendar_mutations_bind_resource_to_acting_org(client):
    vacation_start = _future_midnight()
    owner, org, artist = _artist_ctx(client)
    other = register(client, "vacation-foreign-owner@booker.test", "Other")
    other_headers = auth_header(other["token"])
    other_org = client.post(
        "/orgs",
        json={"name": "Other Calendar", "kind": "artist"},
        headers=other_headers,
    ).json()
    vacation = {
        "organization_id": other_org["id"],
        "resource_type": "artist",
        "resource_id": artist["id"],
        "starts_at": vacation_start.isoformat(),
        "ends_at": (vacation_start + timedelta(days=14)).isoformat(),
    }
    assert client.post(
        "/calendar/vacation", json=vacation, headers=other_headers
    ).status_code == 400
    assert client.request(
        "DELETE", "/calendar/vacation",
        json={key: vacation[key] for key in ("organization_id", "resource_type", "resource_id")},
        headers=other_headers,
    ).status_code == 400
    assert client.post(
        "/calendar/ical/import",
        json={
            "organization_id": other_org["id"], "resource_type": "artist",
            "resource_id": artist["id"], "ical_body": "BEGIN:VCALENDAR\nEND:VCALENDAR",
        },
        headers=other_headers,
    ).status_code == 400
    for path in (
        f"/organizations/{org['id']}/calendar-targets",
        f"/organizations/{org['id']}/vacation",
    ):
        assert client.get(path, headers=other_headers).status_code == 403
    assert client.post(
        "/calendar/vacation",
        json={**vacation, "organization_id": org["id"]},
        headers=other_headers,
    ).status_code == 403
    assert client.get(
        f"/organizations/{org['id']}/vacation",
        headers=auth_header(owner["token"]),
    ).json()["items"][0]["active"] is False


def test_vacation_rejects_past_end(client):
    owner, org, artist = _artist_ctx(client)
    res = client.post(
        "/calendar/vacation",
        json={
            "organization_id": org["id"],
            "resource_type": "artist",
            "resource_id": artist["id"],
            "starts_at": "2020-01-01T00:00:00+00:00",
            "ends_at": "2020-01-10T00:00:00+00:00",
        },
        headers=auth_header(owner["token"]),
    )
    assert res.status_code == 400
