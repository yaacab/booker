"""ART-05: enumerate every actual artist profile within the scoped organization."""

from booker_api.models import AvailabilitySlot
from tests.conftest import auth_header, register
from tests.test_ical_import import SAMPLE_ICAL, _artist_ctx


def _setup(client):
    owner, org, first = _artist_ctx(client)
    owner_headers = auth_header(owner["token"])
    create_second = client.post(
        "/artists",
        json={"organization_id": org["id"], "name": "DJ Second", "category": "dj"},
        headers=owner_headers,
    )
    assert create_second.status_code == 200, create_second.text
    second = create_second.json()
    assert first["id"] != second["id"]

    viewer = register(client, "multi-artist-viewer@booker.test", "Viewer")
    added = client.post(
        f"/orgs/{org['id']}/members",
        json={"user_id": viewer["user_id"], "role": "viewer"},
        headers=owner_headers,
    )
    assert added.status_code == 200, added.text

    foreign = register(client, "multi-artist-foreign@booker.test", "Foreign")
    foreign_headers = auth_header(foreign["token"])
    foreign_org = client.post("/orgs", json={"name": "Other artists", "kind": "artist"}, headers=foreign_headers)
    assert foreign_org.status_code == 200, foreign_org.text
    foreign_artist = client.post(
        "/artists",
        json={"organization_id": foreign_org.json()["id"], "name": "Foreign DJ", "category": "dj"},
        headers=foreign_headers,
    )
    assert foreign_artist.status_code == 200, foreign_artist.text

    return (
        owner_headers, auth_header(viewer["token"]), foreign_headers, org["id"],
        first, second, foreign_org.json()["id"], foreign_artist.json(),
    )


def _target(artist):
    return {"resource_type": "artist", "resource_id": artist["id"], "label": artist["name"]}


def test_calendar_target_list_all_artist_profiles_scoped_and_stable(client, SessionLocal):
    owner, viewer, foreign, org_id, first, second, foreign_org_id, foreign_artist = _setup(client)
    path = f"/organizations/{org_id}/calendar-targets"
    expected = sorted((_target(first), _target(second)), key=lambda item: item["resource_id"])

    for headers in (owner, viewer, owner):
        response = client.get(path, headers=headers)
        assert response.status_code == 200, response.text
        assert response.json() == {"items": expected}
        status = client.get(f"/organizations/{org_id}/vacation", headers=headers)
        assert status.status_code == 200, status.text
        assert status.json() == {
            "items": [dict(item, active=False, starts_at=None, ends_at=None) for item in expected],
        }

    assert client.get(path, headers=foreign).status_code == 403
    assert client.get(path).status_code == 401
    other_path = f"/organizations/{foreign_org_id}/calendar-targets"
    assert client.get(other_path, headers=owner).status_code == 403
    assert client.get(other_path, headers=viewer).status_code == 403
    assert client.get(other_path, headers=foreign).json() == {"items": [_target(foreign_artist)]}
    with SessionLocal() as db:
        assert db.query(AvailabilitySlot).count() == 0


def test_existing_ical_writer_scope_remains_exact_for_second_artist(client, SessionLocal):
    owner, viewer, foreign, org_id, first, second, foreign_org_id, foreign_artist = _setup(client)
    payload = {
        "organization_id": org_id,
        "resource_type": "artist",
        "resource_id": second["id"],
        "ical_body": SAMPLE_ICAL,
    }
    imported = client.post("/calendar/ical/import", headers=owner, json=payload)
    assert imported.status_code == 200, imported.text
    assert imported.json()["imported"] == 2

    assert client.post("/calendar/ical/import", headers=viewer, json=payload).status_code == 403
    assert client.post("/calendar/ical/import", headers=foreign, json=payload).status_code == 403
    assert client.post(
        "/calendar/ical/import", headers=foreign, json={**payload, "organization_id": foreign_org_id},
    ).status_code == 400
    assert client.post(
        "/calendar/ical/import", headers=owner, json={**payload, "resource_id": foreign_artist["id"]},
    ).status_code == 400
    with SessionLocal() as db:
        slots = db.query(AvailabilitySlot).all()
        assert len(slots) == 2
        assert all(slot.resource_type == "artist" and slot.resource_id == second["id"] for slot in slots)
        assert not any(slot.resource_id == first["id"] or slot.resource_id == foreign_artist["id"] for slot in slots)
