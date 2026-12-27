"""W3-SHARE / W3-COMPARE / E22: shared shortlist revoke + compare."""

import json
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import event

from booker_api.models import Artist, ArtistTariff, Venue, VenueTariff
from tests.conftest import auth_header, publish_artist, publish_venue, register


def _seed(client, names=("DJ Alpha", "DJ Beta", "DJ Gamma"), *, separate_orgs=False):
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
    owners = []
    for name in names:
        if separate_orgs and artists:
            owner = register(client, f"compare{len(artists)}@booker.test", name)
            own_h = auth_header(owner["token"])
            artist_org = client.post("/orgs", json={"name": name, "kind": "artist"}, headers=own_h).json()
        owners.append(owner)
        artists.append(
            client.post(
                "/artists",
                json={"organization_id": artist_org["id"], "name": name, "category": "dj"},
                headers=own_h,
            ).json()
        )
    start = datetime.now(timezone.utc) + timedelta(days=10)
    for artist, owner in zip(artists, owners, strict=True):
        own_h = auth_header(owner["token"])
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


def test_compare_artists(client, SessionLocal):
    ctx = _seed(client)
    first, second, third = [a["id"] for a in ctx["artists"]]
    with SessionLocal() as db:
        for amount in (90000, 45000, 0, -1):
            db.add(ArtistTariff(artist_id=first, title="Private marker", honorarium_rub=amount))
        db.add(ArtistTariff(artist_id=third, title="Boundary", honorarium_rub=1))
        db.commit()
    ids = f"{third},{first},{second}"
    res = client.get(f"/compare?target_type=artist&ids={ids}")
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["target_type"] == "artist"
    assert data["fields"] == ["name", "city", "category", "verified", "capacity", "honorarium_hint"]
    assert data["detail_fields"] == ["formats", "travel_ok", "review_count"]
    expected = {"id", *data["fields"], *data["detail_fields"], "show_rating"}
    assert all(set(c) == expected for c in data["columns"])
    assert all(c["review_count"] == 0 and c["show_rating"] is False for c in data["columns"])
    assert [c["id"] for c in data["columns"]] == [third, first, second]
    assert [c["honorarium_hint"] for c in data["columns"]] == ["от 1 ₽", "от 45 000 ₽", "от 100 000 ₽"]
    assert all(c["capacity"] is None for c in data["columns"])
    assert "Private marker" not in res.text
    assert "предварительный ориентир" in data["note"]
    for invalid in (first, f"{first},{first}", "a,b,c,d,e"):
        assert client.get("/compare", params={"target_type": "artist", "ids": invalid}).status_code == 400
    assert client.get("/compare", params={"target_type": "other", "ids": ids}).status_code == 400
    missing = client.get("/compare", params={"target_type": "artist", "ids": f"{first},missing"})
    assert missing.status_code == 404 and "45 000" not in missing.text

    with SessionLocal() as db:
        db.get(Artist, first).publication_enabled = False
        db.commit()
    hidden = client.get("/compare", params={"target_type": "artist", "ids": ids})
    assert hidden.status_code == 404
    assert "columns" not in hidden.json()
    assert "DJ Alpha" not in hidden.text and "45 000" not in hidden.text


@pytest.mark.parametrize("separate_orgs, expected", [(False, 1), (True, 4)])
def test_compare_review_queries_per_organization(client, engine, separate_orgs, expected):
    artists = _seed(client, ("DJ One", "DJ Two", "DJ Three", "DJ Four"), separate_orgs=separate_orgs)["artists"]
    reads = []

    def track_reviews(conn, cursor, statement, parameters, context, executemany):
        if "from reviews" in statement.lower():
            reads.append(statement)

    ids = ",".join(artist["id"] for artist in artists)
    event.listen(engine, "before_cursor_execute", track_reviews)
    try:
        response = client.get("/compare", params={"target_type": "artist", "ids": ids})
    finally:
        event.remove(engine, "before_cursor_execute", track_reviews)
    assert response.status_code == 200, response.text
    assert len(reads) == expected


def test_compare_public_artist_facts_and_visibility(client, SessionLocal):
    artists = _seed(client, ("DJ One", "DJ Two", "DJ Three", "DJ Four"))["artists"]
    ids = [row["id"] for row in artists]
    riders = [
        json.dumps({"format": " Live ", "formats": [" DJ ", None, {"private": "secret"}, 7, ""],
                    "travel_ok": False, "notes": "private rider"}),
        '{"formats":" Solo, DUO, ", "выезд":"да"}',
        '{"formats":[null, true], "travel":2}',
        "invalid JSON",
    ]
    with SessionLocal() as db:
        for aid, rider in zip(ids, riders, strict=True):
            db.get(Artist, aid).rider_json = rider
        db.commit()
    params = {"target_type": "artist", "ids": ",".join(ids)}
    response = client.get("/compare", params=params)
    assert response.status_code == 200, response.text
    columns = response.json()["columns"]
    assert [c["id"] for c in columns] == ids
    assert [c["formats"] for c in columns] == [["live", "dj"], ["solo", "duo"], [], []]
    assert [c["travel_ok"] for c in columns] == [False, True, None, None]
    assert "secret" not in response.text and "private rider" not in response.text

    for index, aid in enumerate(ids):
        with SessionLocal() as db:
            db.get(Artist, aid).publication_enabled = False
            db.commit()
        for invalid in (aid, "missing"):
            selection = ids.copy()
            selection[index] = invalid
            failed = client.get("/compare", params={**params, "ids": ",".join(selection)})
            assert failed.status_code == 404
            assert set(failed.json()) == {"detail"}
            assert "DJ One" not in failed.text and "review_count" not in failed.text
        with SessionLocal() as db:
            db.get(Artist, aid).publication_enabled = True
            db.commit()


def test_compare_venue_public_tariffs_and_eligibility(client, SessionLocal):
    owner = register(client, "compare-venue@booker.test", "Площадки")
    headers = auth_header(owner["token"])
    org = client.post("/orgs", json={"name": "Залы", "kind": "venue"}, headers=headers).json()
    ids = []
    start = datetime.now(timezone.utc) + timedelta(days=12)
    for capacity in (120, 250, 140, 180):
        venue = client.post(
            "/venues",
            json={"organization_id": org["id"], "name": f"Зал {capacity}", "city": "Москва", "capacity": capacity},
            headers=headers,
        ).json()
        halls = [venue["hall_id"]]
        if capacity == 120:
            extra = client.post(
                f"/venues/{venue['id']}/halls", json={"name": "Малый зал", "capacity": 80}, headers=headers
            )
            assert extra.status_code == 200, extra.text
            halls.append(extra.json()["id"])
        for hall_id in halls:
            slot = client.post(
                "/slots",
                json={
                    "resource_type": "hall",
                    "resource_id": hall_id,
                    "starts_at": start.isoformat(),
                    "ends_at": (start + timedelta(hours=4)).isoformat(),
                },
                headers=headers,
            )
            assert slot.status_code == 200, slot.text
        publish_venue(client, owner, venue["id"])
        ids.append(venue["id"])
    with SessionLocal() as db:
        venue = db.get(Venue, ids[0])
        venue.district = "  Хамовники "
        venue.metro = " Спортивная "
        db.get(Venue, ids[1]).metro = "   "
        for amount in (150000, 72450, 0, -5):
            db.add(VenueTariff(venue_id=ids[0], title="Hidden package marker", honorarium_rub=amount))
        db.commit()
    for count in (3, 4):
        selection = ids[:count][::-1]
        result = client.get("/compare", params={"target_type": "venue", "ids": ",".join(selection)})
        assert result.status_code == 200, result.text
        assert [row["id"] for row in result.json()["columns"]] == selection
    params = {"target_type": "venue", "ids": f"{ids[1]},{ids[0]}"}
    response = client.get("/compare", params=params)
    assert response.status_code == 200, response.text
    columns = response.json()["columns"]
    assert [c["id"] for c in columns] == ids[:2][::-1]
    assert [c["capacity"] for c in columns] == [250, 120]
    assert response.json()["detail_fields"] == ["district", "metro", "hall_count", "review_count"]
    assert [c["district"] for c in columns] == [None, "Хамовники"]
    assert [c["metro"] for c in columns] == [None, "Спортивная"]
    assert [c["hall_count"] for c in columns] == [1, 2]
    assert all(c["review_count"] == 0 and not c["show_rating"] for c in columns)
    assert all("formats" not in c and "travel_ok" not in c for c in columns)
    assert [c["honorarium_hint"] for c in columns] == ["от 200 000 ₽", "от 72 450 ₽"]
    assert "Hidden package marker" not in response.text
    artist_id = _seed(client)["artists"][0]["id"]
    for index, vid in enumerate(ids):
        with SessionLocal() as db:
            db.get(Venue, vid).publication_enabled = False
            db.commit()
        for invalid in (vid, artist_id, "missing"):
            selection = ids.copy()
            selection[index] = invalid
            mixed = client.get("/compare", params={**params, "ids": ",".join(selection)})
            assert mixed.status_code == 404
            assert set(mixed.json()) == {"detail"}
            assert "Хамовники" not in mixed.text and "72 450" not in mixed.text
        with SessionLocal() as db:
            db.get(Venue, vid).publication_enabled = True
            db.commit()
    with SessionLocal() as db:
        db.query(VenueTariff).filter(VenueTariff.venue_id == ids[0]).update({"honorarium_rub": 0})
        db.commit()
    unavailable = client.get("/compare", params=params)
    assert unavailable.status_code == 404
    assert "columns" not in unavailable.json() and "Зал 120" not in unavailable.text
    assert "200 000" not in unavailable.text
