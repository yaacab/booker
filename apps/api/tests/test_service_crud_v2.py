"""Service PATCH/DELETE, publish toggle, and tariff sync for V2."""

from tests.conftest import auth_header, register


def _owner_with_artist(client, email="svc-crud@booker.test"):
    owner = register(client, email, "Owner")
    headers = auth_header(owner["token"])
    org = client.post(
        "/orgs", json={"name": "Сцена", "kind": "artist"}, headers=headers
    ).json()
    artist = client.post(
        "/artists",
        json={"organization_id": org["id"], "name": "DJ", "category": "dj"},
        headers=headers,
    ).json()
    return owner, headers, org, artist


def test_patch_publish_and_delete_service(client):
    _owner, headers, org, artist = _owner_with_artist(client)
    created = client.post(
        "/services",
        json={
            "organization_id": org["id"],
            "category_code": "dj",
            "title": "Сет",
            "honorarium_rub": 50000,
            "resource_type": "artist",
            "resource_id": artist["id"],
        },
        headers=headers,
    )
    assert created.status_code == 200, created.text
    service_id = created.json()["id"]

    patched = client.patch(
        f"/services/{service_id}",
        json={"title": "Сет плюс", "published": False, "honorarium_rub": 55000},
        headers=headers,
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["title"] == "Сет плюс"
    assert patched.json()["published"] is False
    assert patched.json()["honorarium_rub"] == 55000

    listed = client.get(f"/services?organization_id={org['id']}", headers=headers).json()
    assert listed["items"][0]["published"] is False
    public = client.get("/services/public?category=dj").json()["items"]
    assert all(item["id"] != service_id for item in public)

    deleted = client.delete(f"/services/{service_id}", headers=headers)
    assert deleted.status_code == 204
    assert client.get(f"/services?organization_id={org['id']}", headers=headers).json()["items"] == []


def test_sync_service_creates_catalog_tariff(client):
    _owner, headers, org, artist = _owner_with_artist(client, "svc-sync@booker.test")
    service = client.post(
        "/services",
        json={
            "organization_id": org["id"],
            "category_code": "dj",
            "title": "Свадебный сет",
            "honorarium_rub": 90000,
            "resource_type": "artist",
            "resource_id": artist["id"],
        },
        headers=headers,
    ).json()
    synced = client.post(f"/services/{service['id']}/sync-tariff", headers=headers)
    assert synced.status_code == 200, synced.text
    assert synced.json()["created"] is True
    profile = client.get(f"/artists/{artist['id']}", headers=headers).json()
    assert any(
        t["title"] == "Свадебный сет" and t["honorarium_rub"] == 90000
        for t in profile["tariffs"]
    )
    again = client.post(f"/services/{service['id']}/sync-tariff", headers=headers)
    assert again.status_code == 200
    assert again.json()["created"] is False


def test_foreign_cannot_patch_service(client):
    _owner, headers, org, artist = _owner_with_artist(client, "svc-owner2@booker.test")
    service = client.post(
        "/services",
        json={
            "organization_id": org["id"],
            "category_code": "dj",
            "title": "Private",
            "resource_type": "artist",
            "resource_id": artist["id"],
            "honorarium_rub": 10000,
        },
        headers=headers,
    ).json()
    foreign = register(client, "svc-foreign@booker.test", "Foreign")
    stolen = client.patch(
        f"/services/{service['id']}",
        json={"published": False},
        headers=auth_header(foreign["token"]),
    )
    assert stolen.status_code in {403, 404}


def test_draft_only_service_update_is_scoped_and_idempotent(client, SessionLocal):
    from booker_api.models import AuditLog

    _, headers, org, artist = _owner_with_artist(client, "draft-edit@booker.test")
    manager = register(client, "draft-manager@booker.test", "Manager")
    viewer = register(client, "draft-viewer@booker.test", "Viewer")
    outsider = register(client, "draft-outsider@booker.test", "Outsider")
    for user, role in [(manager, "manager"), (viewer, "viewer")]:
        assert client.post(f"/orgs/{org['id']}/members", headers=headers,
                           json={"user_id": user["user_id"], "role": role}).status_code == 200
    created = client.post("/services", headers=headers, json={
        "organization_id": org["id"], "category_code": "dj", "resource_type": "artist",
        "resource_id": artist["id"], "title": "Скрытый сет", "description": "Старое",
        "honorarium_rub": 50000, "published": False,
    }).json()
    path = f"/services/{created['id']}"
    guard = f"{path}?draft_only=true"

    def audits():
        with SessionLocal() as db:
            return db.query(AuditLog).filter_by(action="service.updated", entity_id=created["id"]).count()

    assert audits() == 0
    for invalid in [{}, {"title": "   "}, {"title": None}, {"description": None},
                    {"title": "x"*256}, {"honorarium_rub": 1.5}, {"honorarium_rub": 0},
                    {"honorarium_rub": 2_147_483_648}, {"published": True}, {"city": "Москва"}]:
        assert client.patch(guard, headers=headers, json=invalid).status_code == 422, invalid
    for user in [viewer, outsider]:
        assert client.patch(guard, headers=auth_header(user["token"]),
                            json={"title": "Не разрешено"}).status_code == 403
    assert audits() == 0
    edited = client.patch(guard, headers=headers,
                          json={"title": " Новое название ", "description": " Новое ", "honorarium_rub": 55000})
    assert edited.status_code == 200, edited.text
    expected = {**created, "title": "Новое название", "description": "Новое", "honorarium_rub": 55000}
    assert edited.json() == expected
    assert audits() == 1
    assert client.patch(guard, headers=headers, json={"title": "Новое название"}).json() == expected
    assert audits() == 1
    cleared = client.patch(guard, headers=auth_header(manager["token"]),
                            json={"description": "", "honorarium_rub": None})
    assert cleared.status_code == 200, cleared.text
    expected.update(description="", honorarium_rub=None)
    assert cleared.json() == expected
    assert audits() == 2
    assert client.get(f"/services?organization_id={org['id']}", headers=headers).json()["items"] == [expected]
    assert created["id"] not in [item["id"] for item in client.get("/services/public").json()["items"]]
    profile = client.get(f"/artists/{artist['id']}", headers=headers).json()
    assert not profile["tariffs"]
    # Existing unguarded publication behavior remains compatible.
    assert client.patch(path, headers=headers, json={"published": True}).status_code == 200
    assert client.patch(guard, headers=headers, json={"title": "Не должно попасть в каталог"}).status_code == 409
    assert audits() == 3
    assert client.get(f"/services?organization_id={org['id']}", headers=headers).json()["items"] == [{**expected, "published": True}]
