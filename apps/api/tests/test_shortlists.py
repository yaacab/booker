"""W3-SHARE / W3-COMPARE / E22: shared shortlist revoke + compare."""

from datetime import datetime, timedelta, timezone

from tests.conftest import auth_header, publish_artist, register


def _seed(client):
    customer = register(client, "share-cust@booker.test", "Заказчик")
    owner = register(client, "share-supply@booker.test", "Снабжение")
    cust_h = auth_header(customer["token"])
    own_h = auth_header(owner["token"])
    cust_org = client.post(
        "/orgs",
        json={"name": "Клиент SHARE", "kind": "customer"},
        headers=cust_h,
    ).json()
    artist_org = client.post(
        "/orgs",
        json={"name": "Артисты SHARE", "kind": "artist"},
        headers=own_h,
    ).json()
    artists = []
    for name in ("DJ Alpha", "DJ Beta", "DJ Gamma"):
        artists.append(
            client.post(
                "/artists",
                json={"organization_id": artist_org["id"], "name": name, "category": "dj"},
                headers=own_h,
            ).json()
        )
    start = datetime.now(timezone.utc) + timedelta(days=10)
    for artist in artists:
        slot = client.post(
            "/slots",
            json={
                "resource_type": "artist",
                "resource_id": artist["id"],
                "starts_at": start.isoformat(),
                "ends_at": (start + timedelta(hours=4)).isoformat(),
            },
            headers=own_h,
        )
        assert slot.status_code == 200, slot.text
        publish_artist(client, owner, artist["id"])
    fav_ids = []
    for artist in artists[:3]:
        fav = client.post(
            "/favorites",
            json={
                "target_type": "artist",
                "target_id": artist["id"],
                "organization_id": cust_org["id"],
            },
            headers=cust_h,
        )
        assert fav.status_code == 201, fav.text
        fav_ids.append(fav.json()["id"])
    return {
        "cust_h": cust_h,
        "cust_org": cust_org,
        "artists": artists,
        "fav_ids": fav_ids,
        "stranger": auth_header(register(client, "share-other@booker.test", "Другой")["token"]),
    }


def test_create_public_share_and_revoke(client):
    ctx = _seed(client)
    created = client.post(
        "/shortlists",
        json={
            "organization_id": ctx["cust_org"]["id"],
            "target_type": "artist",
            "title": "Кандидаты на пятницу",
            "favorite_ids": ctx["fav_ids"],
        },
        headers=ctx["cust_h"],
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["token"]
    assert body["share_path"].startswith("/s/")
    assert len(body["items"]) == 3
    assert "phone" not in str(body).lower()

    public = client.get(f"/shared/{body['token']}")
    assert public.status_code == 200, public.text
    assert public.headers.get("cache-control") == "no-store"
    pub = public.json()
    assert pub["robots"] == "noindex"
    assert len(pub["items"]) == 3
    assert all("name" in it for it in pub["items"])

    revoked = client.post(
        f"/shortlists/{body['id']}/revoke",
        headers=ctx["cust_h"],
    )
    assert revoked.status_code == 200
    assert revoked.json()["revoked_at"] is not None

    gone = client.get(f"/shared/{body['token']}")
    assert gone.status_code == 404
    assert gone.headers.get("cache-control") == "no-store"


def test_unknown_and_expired_share_are_not_stored(client, SessionLocal):
    from booker_api.models import SharedShortlist, utcnow

    ctx = _seed(client)
    created = client.post(
        "/shortlists",
        json={
            "organization_id": ctx["cust_org"]["id"],
            "target_type": "artist",
            "favorite_ids": ctx["fav_ids"][:2],
        },
        headers=ctx["cust_h"],
    )
    assert created.status_code == 201
    body = created.json()
    with SessionLocal() as db:
        row = db.get(SharedShortlist, body["id"])
        row.expires_at = utcnow() - timedelta(seconds=1)
        db.commit()

    for token in ("unknown", body["token"]):
        response = client.get(f"/shared/{token}")
        assert response.status_code == 404
        assert response.headers.get("cache-control") == "no-store"


def test_stranger_cannot_revoke(client):
    ctx = _seed(client)
    created = client.post(
        "/shortlists",
        json={
            "organization_id": ctx["cust_org"]["id"],
            "target_type": "artist",
            "favorite_ids": ctx["fav_ids"][:2],
        },
        headers=ctx["cust_h"],
    ).json()
    denied = client.post(
        f"/shortlists/{created['id']}/revoke",
        headers=ctx["stranger"],
    )
    assert denied.status_code == 404


def test_viewer_cannot_publish_organization_shortlist(client):
    ctx = _seed(client)
    viewer = register(client, "share-viewer@booker.test", "Viewer")
    owner_headers = ctx["cust_h"]
    assert client.post(
        f"/orgs/{ctx['cust_org']['id']}/members",
        json={"user_id": viewer["user_id"], "role": "viewer"},
        headers=owner_headers,
    ).status_code == 200
    viewer_headers = auth_header(viewer["token"])
    favorite_ids = []
    for artist in ctx["artists"][:2]:
        favorite = client.post(
            "/favorites",
            json={
                "organization_id": ctx["cust_org"]["id"],
                "target_type": "artist", "target_id": artist["id"],
            },
            headers=viewer_headers,
        )
        assert favorite.status_code == 201
        favorite_ids.append(favorite.json()["id"])
    denied = client.post(
        "/shortlists",
        json={
            "organization_id": ctx["cust_org"]["id"],
            "target_type": "artist", "favorite_ids": favorite_ids,
        },
        headers=viewer_headers,
    )
    assert denied.status_code == 403


def test_compare_artists(client):
    ctx = _seed(client)
    ids = ",".join(a["id"] for a in ctx["artists"][:3])
    res = client.get(f"/compare?target_type=artist&ids={ids}")
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["target_type"] == "artist"
    assert len(data["columns"]) == 3
    assert "неизвестно" in str(data) or all("name" in c for c in data["columns"])
