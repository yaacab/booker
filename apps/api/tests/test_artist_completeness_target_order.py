"""Organization-level readiness must refer to the same canonical default artist."""

from datetime import datetime, timedelta, timezone

from booker_api.models import Artist
from tests.conftest import auth_header, publish_artist, register

# The first inserted artist deliberately sorts after the second. UUID4 IDs
# have no creation-time ordering guarantee; the API's list is ordered by ID.
FIRST_INSERTED = "f0000000-0000-4000-8000-000000000001"
FIRST_TARGET = "10000000-0000-4000-8000-000000000002"


def test_artist_readiness_matches_first_calendar_target_not_first_inserted(client, SessionLocal):
    owner = register(client, "readiness-order@booker.test")
    headers = auth_header(owner["token"])
    org = client.post("/orgs", json={"name": "Synthetic multi artist", "kind": "artist"}, headers=headers)
    assert org.status_code == 200, org.text
    org_id = org.json()["id"]
    completeness_path = f"/organizations/{org_id}/supply-completeness"
    targets_path = f"/organizations/{org_id}/calendar-targets"

    empty = client.get(completeness_path, headers=headers)
    assert empty.status_code == 200
    assert empty.json()["score"] == 0 and not empty.json()["eligible"]
    assert "resource_id" not in empty.json()
    assert client.get(targets_path, headers=headers).json() == {"items": []}

    with SessionLocal() as db:
        db.add(Artist(id=FIRST_INSERTED, organization_id=org_id, name="Ready first inserted", category="dj"))
        db.commit()
    start = datetime.now(timezone.utc) + timedelta(days=6)
    slot = client.post("/slots", headers=headers, json={
        "resource_type": "artist",
        "resource_id": FIRST_INSERTED,
        "starts_at": start.isoformat(),
        "ends_at": (start + timedelta(hours=2)).isoformat(),
    })
    assert slot.status_code == 200, slot.text
    publish_artist(client, owner, FIRST_INSERTED)

    ready = client.get(completeness_path, headers=headers)
    assert ready.status_code == 200
    assert ready.json()["resource_id"] == FIRST_INSERTED
    assert ready.json()["score"] == 100 and ready.json()["eligible"] is True
    assert ready.json()["publication_enabled"] is True
    assert client.get(targets_path, headers=headers).json()["items"][0]["resource_id"] == FIRST_INSERTED

    with SessionLocal() as db:
        db.add(Artist(id=FIRST_TARGET, organization_id=org_id, name="Draft first target", category="dj"))
        db.commit()

    targets = client.get(targets_path, headers=headers)
    assert targets.status_code == 200
    assert [item["resource_id"] for item in targets.json()["items"]] == [FIRST_TARGET, FIRST_INSERTED]
    for _ in range(2):
        result = client.get(completeness_path, headers=headers)
        assert result.status_code == 200
        body = result.json()
        assert body["resource_type"] == "artist" and body["resource_id"] == FIRST_TARGET
        assert body["publication_enabled"] is False and body["publication_state_version"] == 0
        assert body["eligible"] is False and body["score"] < 100
        assert "publication_enabled" in body["reason_codes"] and "tariff" in body["reason_codes"]
        flags = {item["id"]: item["done"] for item in body["items"]}
        assert flags["catalog_profile"] is True and flags["publication_enabled"] is False
        assert flags["tariff"] is False and flags["calendar_entries"] is False
    assert client.get(f"/artists/{FIRST_INSERTED}").status_code == 200
    assert client.get(f"/artists/{FIRST_TARGET}").status_code == 404

    viewer = register(client, "readiness-order-viewer@booker.test")
    added = client.post(
        f"/orgs/{org_id}/members", json={"user_id": viewer["user_id"], "role": "viewer"}, headers=headers,
    )
    assert added.status_code == 200
    assert client.get(completeness_path, headers=auth_header(viewer["token"])).json() == body
    foreign = register(client, "readiness-order-foreign@booker.test")
    assert client.get(completeness_path, headers=auth_header(foreign["token"])).status_code == 403
