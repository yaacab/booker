"""W3-SHARE / W3-COMPARE / E22: shared shortlist revoke + compare."""

import json
from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import event

from booker_api.models import (
    Artist,
    ArtistTariff,
    AvailabilitySlot,
    Booking,
    BookingHold,
    Venue,
    VenueHall,
    VenueTariff,
)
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


def _compare_msk_day(day):
    msk = ZoneInfo("Europe/Moscow")
    start = datetime.combine(day, time.min, tzinfo=msk).astimezone(timezone.utc)
    return start, start + timedelta(days=1)


def test_compare_date_is_optional_strict_and_keeps_legacy_response(client, SessionLocal):
    artists = _seed(client, ("DJ Date One", "DJ Date Two"))["artists"]
    ids = ",".join(row["id"] for row in artists)
    legacy = client.get("/compare", params={"target_type": "artist", "ids": ids})
    assert legacy.status_code == 200
    assert "availability_date" not in legacy.json()
    assert "availability_on_date" not in legacy.json()["detail_fields"]
    assert all("availability_on_date" not in row for row in legacy.json()["columns"])

    msk_today = datetime.now(timezone.utc).astimezone(ZoneInfo("Europe/Moscow")).date()
    invalid_dates = (
        "2026-2-03",
        "2026-02-30",
        "not-a-date",
        (msk_today - timedelta(days=1)).isoformat(),
    )
    for selected in invalid_dates:
        response = client.get(
            "/compare", params={"target_type": "artist", "ids": ids, "date": selected}
        )
        assert response.status_code == 400, (selected, response.text)


def test_compare_date_uses_moscow_day_and_masks_busy_held_and_confirmed(client, SessionLocal):
    artists = _seed(client, ("DJ Date One", "DJ Date Two"))["artists"]
    selected = datetime.now(timezone.utc).astimezone(ZoneInfo("Europe/Moscow")).date() + timedelta(
        days=40
    )
    day_start, day_end = _compare_msk_day(selected)
    with SessionLocal() as db:
        first = db.get(Artist, artists[0]["id"])
        first.calendar_confirmed_through = day_end + timedelta(days=90)
        db.add_all(
            [
                AvailabilitySlot(
                    resource_type="artist",
                    resource_id=first.id,
                    starts_at=day_start,
                    ends_at=day_start + timedelta(hours=4),
                    status="open",
                ),
                # Touching the right boundary is half-open and must not mask the open slot.
                AvailabilitySlot(
                    resource_type="artist",
                    resource_id=first.id,
                    starts_at=day_start + timedelta(hours=4),
                    ends_at=day_start + timedelta(hours=5),
                    status="busy",
                ),
            ]
        )
        second = db.get(Artist, artists[1]["id"])
        second.calendar_confirmed_through = datetime.now(timezone.utc) + timedelta(days=31)
        db.add(
            AvailabilitySlot(
                resource_type="artist",
                resource_id=second.id,
                starts_at=day_start,
                ends_at=day_start + timedelta(hours=4),
                status="open",
            )
        )
        db.commit()

    params = {
        "target_type": "artist",
        "ids": ",".join(row["id"] for row in artists),
        "date": selected.isoformat(),
    }
    response = client.get("/compare", params=params)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["availability_date"] == selected.isoformat()
    assert data["detail_fields"][-1] == "availability_on_date"
    assert [row["availability_on_date"] for row in data["columns"]] == ["published_open", "unknown"]

    with SessionLocal() as db:
        busy = AvailabilitySlot(
            resource_type="artist",
            resource_id=artists[0]["id"],
            starts_at=day_start + timedelta(hours=1),
            ends_at=day_start + timedelta(hours=2),
            status="busy",
            external_uid="synthetic-ical-block",
        )
        db.add(busy)
        db.commit()
        busy_id = busy.id
    busy_masked = client.get("/compare", params=params)
    assert busy_masked.status_code == 200
    assert [row["availability_on_date"] for row in busy_masked.json()["columns"]] == [
        "unknown",
        "unknown",
    ]

    with SessionLocal() as db:
        db.delete(db.get(AvailabilitySlot, busy_id))
        db.add(
            AvailabilitySlot(
                resource_type="artist",
                resource_id=artists[0]["id"],
                starts_at=day_start + timedelta(hours=1),
                ends_at=day_start + timedelta(hours=2),
                status="held",
            )
        )
        db.commit()
    masked = client.get("/compare", params=params)
    assert masked.status_code == 200
    assert [row["availability_on_date"] for row in masked.json()["columns"]] == [
        "unknown",
        "unknown",
    ]
    with SessionLocal() as db:
        held = (
            db.query(AvailabilitySlot)
            .filter(
                AvailabilitySlot.resource_id == artists[0]["id"], AvailabilitySlot.status == "held"
            )
            .one()
        )
        assert held.status == "held"  # Read-only: do not expire or release holds.
        held.status = "confirmed"
        db.commit()
    confirmed = client.get("/compare", params=params)
    assert confirmed.status_code == 200
    assert [row["availability_on_date"] for row in confirmed.json()["columns"]] == [
        "unknown",
        "unknown",
    ]


def test_compare_date_ignores_open_slot_that_started_earlier_today(client, SessionLocal):
    artists = _seed(client, ("DJ Past Slot", "DJ No Slot"))["artists"]
    selected = datetime.now(timezone.utc).astimezone(ZoneInfo("Europe/Moscow")).date()
    current = datetime.now(timezone.utc)
    with SessionLocal() as db:
        db.add(
            AvailabilitySlot(
                resource_type="artist",
                resource_id=artists[0]["id"],
                starts_at=current - timedelta(minutes=1),
                ends_at=current + timedelta(hours=1),
                status="open",
            )
        )
        db.commit()
    response = client.get(
        "/compare",
        params={
            "target_type": "artist",
            "ids": ",".join(row["id"] for row in artists),
            "date": selected.isoformat(),
        },
    )
    assert response.status_code == 200, response.text
    assert [row["availability_on_date"] for row in response.json()["columns"]] == [
        "unknown",
        "unknown",
    ]


def test_compare_date_is_unknown_for_non_owner_venue_availability(client, SessionLocal):
    owner = register(client, "compare-date-venue@booker.test", "Площадки")
    headers = auth_header(owner["token"])
    org = client.post(
        "/orgs", json={"name": "Дата площадки", "kind": "venue"}, headers=headers
    ).json()
    venue = client.post(
        "/venues",
        json={"organization_id": org["id"], "name": "Зал даты", "city": "Москва"},
        headers=headers,
    ).json()
    publication_slot_start = datetime.now(timezone.utc) + timedelta(days=12)
    assert (
        client.post(
            "/slots",
            json={
                "resource_type": "hall",
                "resource_id": venue["hall_id"],
                "starts_at": publication_slot_start.isoformat(),
                "ends_at": (publication_slot_start + timedelta(hours=3)).isoformat(),
            },
            headers=headers,
        ).status_code
        == 200
    )
    publish_venue(client, owner, venue["id"])
    selected = datetime.now(timezone.utc).astimezone(ZoneInfo("Europe/Moscow")).date() + timedelta(
        days=5
    )
    day_start, day_end = _compare_msk_day(selected)
    with SessionLocal() as db:
        row = db.get(Venue, venue["id"])
        row.calendar_confirmed_through = day_end + timedelta(days=90)
        db.add(
            AvailabilitySlot(
                resource_type="hall",
                resource_id=venue["hall_id"],
                starts_at=day_start,
                ends_at=day_start + timedelta(hours=3),
                status="open",
            )
        )
        db.commit()

    params = {"target_type": "venue", "ids": f"{venue['id']},missing", "date": selected.isoformat()}
    # Missing or hidden entries still fail closed as a whole; no date facts leak.
    missing = client.get("/compare", params=params)
    assert missing.status_code == 404
    assert set(missing.json()) == {"detail"}
    params["ids"] = (
        f"{venue['id']},{_seed(client, ('DJ Date Other', 'DJ Date Final'))['artists'][0]['id']}"
    )
    mixed = client.get("/compare", params=params)
    assert mixed.status_code == 404 and set(mixed.json()) == {"detail"}

    # Compare is same-kind; use a second published venue for the actual venue result.
    second = client.post(
        "/venues",
        json={"organization_id": org["id"], "name": "Зал даты 2", "city": "Москва"},
        headers=headers,
    ).json()
    assert (
        client.post(
            "/slots",
            json={
                "resource_type": "hall",
                "resource_id": second["hall_id"],
                "starts_at": publication_slot_start.isoformat(),
                "ends_at": (publication_slot_start + timedelta(hours=3)).isoformat(),
            },
            headers=headers,
        ).status_code
        == 200
    )
    publish_venue(client, owner, second["id"])
    params["ids"] = f"{venue['id']},{second['id']}"
    with SessionLocal() as db:
        second_row = db.get(Venue, second["id"])
        second_row.calendar_confirmed_through = day_end + timedelta(days=90)
        db.add(
            AvailabilitySlot(
                resource_type="hall",
                resource_id=second["hall_id"],
                starts_at=day_start,
                ends_at=day_start + timedelta(hours=3),
                status="open",
            )
        )
        db.commit()
    owner_result = client.get("/compare", params=params)
    assert owner_result.status_code == 200, owner_result.text
    assert [row["availability_on_date"] for row in owner_result.json()["columns"]] == [
        "published_open",
        "published_open",
    ]

    interval_params = {
        **params, "starts_at": day_start.isoformat(),
        "ends_at": (day_start + timedelta(hours=3)).isoformat(),
    }
    owner_interval = client.get("/compare", params=interval_params)
    assert owner_interval.status_code == 200
    assert [row["availability_on_interval"] for row in owner_interval.json()["columns"]] == [
        "published_open", "published_open",
    ]
    with SessionLocal() as db:
        first_slot = db.query(AvailabilitySlot).filter(
            AvailabilitySlot.resource_type == "hall",
            AvailabilitySlot.resource_id == venue["hall_id"],
            AvailabilitySlot.starts_at == day_start,
        ).one()
        first_slot.ends_at = day_start + timedelta(hours=1)
        extra_hall = VenueHall(venue_id=venue["id"], name="Synthetic extra hall", capacity=80)
        db.add(extra_hall)
        db.flush()
        db.add(AvailabilitySlot(
            resource_type="hall", resource_id=extra_hall.id,
            starts_at=day_start + timedelta(hours=1), ends_at=day_start + timedelta(hours=3),
            status="open",
        ))
        db.commit()
    split_halls = client.get("/compare", params=interval_params)
    assert split_halls.status_code == 200, split_halls.text
    assert [row["availability_on_interval"] for row in split_halls.json()["columns"]] == [
        "unknown", "published_open",
    ]

    with SessionLocal() as db:
        db.get(Venue, venue["id"]).listing_origin = "open_data"
        db.get(Venue, venue["id"]).availability_mode = "research"
        db.commit()
    result = client.get("/compare", params=params)
    assert result.status_code == 200, result.text
    assert [row["availability_on_date"] for row in result.json()["columns"]] == [
        "unknown",
        "published_open",
    ]
    research_interval = client.get("/compare", params=interval_params)
    assert research_interval.status_code == 200
    assert [row["availability_on_interval"] for row in research_interval.json()["columns"]] == [
        "unknown", "published_open",
    ]
    with SessionLocal() as db:
        db.get(Venue, second["id"]).publication_enabled = False
        db.commit()
    hidden = client.get("/compare", params=params)
    assert hidden.status_code == 404
    assert set(hidden.json()) == {"detail"}
    assert "availability_on_date" not in hidden.text and "published_open" not in hidden.text
    hidden_interval = client.get("/compare", params=interval_params)
    assert hidden_interval.status_code == 404 and set(hidden_interval.json()) == {"detail"}


def test_compare_date_does_not_expire_or_expose_expired_hold(client, SessionLocal):
    from tests.test_offers import ack_both, setup_negotiation

    ctx = setup_negotiation(client)
    ack_both(client, ctx)
    held = client.post(
        f"/bookings/{ctx['booking_id']}/hold",
        headers=auth_header(ctx["customer"]["token"]),
    )
    assert held.status_code == 200, held.text
    held_slot_id = ctx["slot"]["id"]
    with SessionLocal() as db:
        selected = (
            db.get(AvailabilitySlot, held_slot_id)
            .starts_at.astimezone(ZoneInfo("Europe/Moscow"))
            .date()
        )
    extra = _seed(client, ("DJ Date Open One", "DJ Date Open Two"))["artists"]
    day_start, _ = _compare_msk_day(selected)
    with SessionLocal() as db:
        active_hold = db.query(BookingHold).filter_by(booking_id=ctx["booking_id"]).one()
        active_hold.expires_at = datetime.now(timezone.utc) - timedelta(minutes=1)
        for artist in extra:
            db.add(
                AvailabilitySlot(
                    resource_type="artist",
                    resource_id=artist["id"],
                    starts_at=day_start + timedelta(hours=8),
                    ends_at=day_start + timedelta(hours=10),
                    status="open",
                )
            )
        db.commit()

    response = client.get(
        "/compare",
        params={
            "target_type": "artist",
            "ids": ",".join([ctx["artist"]["id"], *(row["id"] for row in extra)]),
            "date": selected.isoformat(),
        },
    )
    assert response.status_code == 200, response.text
    states = {row["id"]: row["availability_on_date"] for row in response.json()["columns"]}
    assert states[ctx["artist"]["id"]] == "unknown"
    assert all(states[row["id"]] == "published_open" for row in extra)
    interval = client.get(
        "/compare",
        params={
            "target_type": "artist",
            "ids": ",".join([ctx["artist"]["id"], *(row["id"] for row in extra)]),
            "date": selected.isoformat(),
            "starts_at": (day_start + timedelta(hours=8)).isoformat(),
            "ends_at": (day_start + timedelta(hours=10)).isoformat(),
        },
    )
    assert interval.status_code == 200, interval.text
    states = {row["id"]: row["availability_on_interval"] for row in interval.json()["columns"]}
    assert states[ctx["artist"]["id"]] == "unknown"
    assert all(states[row["id"]] == "published_open" for row in extra)
    with SessionLocal() as db:
        hold = db.query(BookingHold).filter_by(booking_id=ctx["booking_id"]).one()
        booking = db.get(Booking, ctx["booking_id"])
        assert hold.status == "active"
        assert hold.expires_at.replace(tzinfo=timezone.utc) < datetime.now(timezone.utc)
        assert db.get(AvailabilitySlot, held_slot_id).status == "held"
        assert booking.status != "Cancelled"


@pytest.mark.parametrize("blocker_status", ["busy", "held", "confirmed"])
def test_compare_date_loads_only_day_candidates_and_bounded_blockers(
    client, SessionLocal, blocker_status
):
    from sqlalchemy.dialects import postgresql
    from sqlalchemy.orm import Session

    artists = _seed(client, ("DJ Bounded One", "DJ Bounded Two", "DJ Without Candidate"))["artists"]
    first, second, third = (row["id"] for row in artists)
    selected = datetime.now(timezone.utc).astimezone(ZoneInfo("Europe/Moscow")).date() + timedelta(
        days=5
    )
    day_start, day_end = _compare_msk_day(selected)
    expected_loaded = set()
    with SessionLocal() as db:
        for resource_id in (first, second):
            for i in range(80):
                start = day_start - timedelta(days=100 + i)
                db.add(
                    AvailabilitySlot(
                        resource_type="artist",
                        resource_id=resource_id,
                        starts_at=start,
                        ends_at=start + timedelta(hours=1),
                        status=("open", "busy", "held", "confirmed")[i % 4],
                    )
                )
            db.add_all(
                [
                    AvailabilitySlot(
                        resource_type="artist",
                        resource_id=resource_id,
                        starts_at=day_end,
                        ends_at=day_end + timedelta(hours=1),
                        status="open",
                    ),
                    AvailabilitySlot(
                        resource_type="artist",
                        resource_id=resource_id,
                        starts_at=day_end + timedelta(days=20),
                        ends_at=day_end + timedelta(days=20, hours=2),
                        status="confirmed",
                    ),
                ]
            )

        # The first open extends across midnight; the blocker starts on the next
        # day, but must mask the entire slot. Second's own slot remains open.
        day_candidates = [
            AvailabilitySlot(
                resource_type="artist",
                resource_id=resource_id,
                starts_at=day_end - timedelta(hours=1),
                ends_at=day_end + timedelta(hours=2),
                status="open",
            )
            for resource_id in (first, second)
        ]
        cross_day = AvailabilitySlot(
            resource_type="artist",
            resource_id=first,
            starts_at=day_end,
            ends_at=day_end + timedelta(hours=1),
            status=blocker_status,
        )
        db.add_all([*day_candidates, cross_day])
        db.add_all(
            [
                AvailabilitySlot(
                    resource_type="artist",
                    resource_id=second,
                    starts_at=day_end + timedelta(hours=2),
                    ends_at=day_end + timedelta(hours=3),
                    status="held",
                ),
                AvailabilitySlot(
                    resource_type="hall",
                    resource_id=second,
                    starts_at=day_end,
                    ends_at=day_end + timedelta(hours=1),
                    status="confirmed",
                ),
                # Eligible resource, but no day candidate: do not load its blocker.
                AvailabilitySlot(
                    resource_type="artist",
                    resource_id=third,
                    starts_at=day_end,
                    ends_at=day_end + timedelta(hours=1),
                    status="held",
                ),
            ]
        )
        db.flush()
        expected_loaded.update(slot.id for slot in [*day_candidates, cross_day])
        db.commit()

    loaded = []
    compiled_postgres = []

    def on_load(slot, _context):
        loaded.append(slot.id)

    def on_query(state):
        if state.is_select and "availability_slots" in str(state.statement):
            compiled_postgres.append(str(state.statement.compile(dialect=postgresql.dialect())))

    event.listen(AvailabilitySlot, "load", on_load)
    event.listen(Session, "do_orm_execute", on_query)
    try:
        response = client.get(
            "/compare", params={
                "target_type": "artist",
                "ids": f"{first},{second},{third}",
                "date": selected.isoformat(),
            }
        )
    finally:
        event.remove(Session, "do_orm_execute", on_query)
        event.remove(AvailabilitySlot, "load", on_load)
    assert response.status_code == 200, response.text
    assert [row["availability_on_date"] for row in response.json()["columns"]] == [
        "unknown", "published_open", "unknown",
    ]
    assert set(loaded) == expected_loaded and len(loaded) == len(expected_loaded), (
        f"loaded {len(loaded)} slot rows, expected {len(expected_loaded)}"
    )
    assert all(slot_id not in response.text for slot_id in expected_loaded)
    # Publication eligibility reads scalar IDs; only the comparison query loads
    # AvailabilitySlot entities. Compile its actual SQL for PostgreSQL too.
    comparison_sql = [
        statement for statement in compiled_postgres if "compare_open_candidates" in statement
    ]
    assert len(comparison_sql) == 1
    assert "max(compare_open_candidates.ends_at)" in comparison_sql[0]
    assert "min(compare_open_candidates.starts_at)" in comparison_sql[0]
    print(f"{blocker_status}: loaded {len(loaded)} candidate/blocker rows; PostgreSQL compiled")


def test_compare_date_maximum_iso_date_returns_unknown(client):
    artists = _seed(client, ("DJ Max Day One", "DJ Max Day Two"))["artists"]
    response = client.get(
        "/compare",
        params={
            "target_type": "artist",
            "ids": ",".join(row["id"] for row in artists),
            "date": "9999-12-31",
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["availability_date"] == "9999-12-31"
    assert [row["availability_on_date"] for row in response.json()["columns"]] == [
        "unknown", "unknown",
    ]


@pytest.mark.parametrize("blocker_status", ["busy", "held", "confirmed"])
def test_compare_interval_full_cover_cross_day_no_stitch_and_legacy(
    client, SessionLocal, blocker_status
):
    artists = _seed(client, ("Interval clear", "Interval masked", "Interval partial"))["artists"]
    ids = [row["id"] for row in artists]
    selected = datetime.now(timezone.utc).astimezone(ZoneInfo("Europe/Moscow")).date() + timedelta(
        days=5
    )
    _, day_end = _compare_msk_day(selected)
    start, end = day_end - timedelta(hours=1), day_end + timedelta(hours=1)
    with SessionLocal() as db:
        for i, artist_id in enumerate(ids):
            if i < 2:
                ranges = [(start - timedelta(hours=1), end + timedelta(hours=1))]
            else:
                ranges = [(start, day_end), (day_end, end)]
            for left, right in ranges:
                db.add(AvailabilitySlot(
                    resource_type="artist", resource_id=artist_id,
                    starts_at=left, ends_at=right, status="open",
                ))
        # Outside the requested interval itself, inside the full candidate slot.
        db.add(AvailabilitySlot(
            resource_type="artist", resource_id=ids[1],
            starts_at=end, ends_at=end + timedelta(minutes=15), status=blocker_status,
        ))
        db.commit()

    params = {"target_type": "artist", "ids": ",".join(ids), "date": selected.isoformat()}
    legacy = client.get("/compare", params=params).json()
    assert "availability_on_interval" not in legacy["detail_fields"]
    response = client.get("/compare", params={
        **params, "starts_at": start.astimezone(ZoneInfo("Europe/Moscow")).isoformat(),
        "ends_at": end.isoformat(),
    })
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["availability_date"] == selected.isoformat()
    assert data["availability_starts_at"] == start.isoformat().replace("+00:00", "Z")
    assert data["availability_ends_at"] == end.isoformat().replace("+00:00", "Z")
    assert data["detail_fields"][-1] == "availability_on_interval"
    assert "availability_on_date" not in data["detail_fields"]
    assert [c["availability_on_interval"] for c in data["columns"]] == [
        "published_open", "unknown", "unknown",
    ]
    for column, original in zip(data["columns"], legacy["columns"], strict=True):
        assert "availability_on_date" not in column
        assert {k: v for k, v in column.items() if k != "availability_on_interval"} == {
            k: v for k, v in original.items() if k != "availability_on_date"
        }


def test_compare_interval_validation(client):
    artists = _seed(client, ("Interval valid 1", "Interval valid 2"))["artists"]
    selected = datetime.now(timezone.utc).astimezone(ZoneInfo("Europe/Moscow")).date() + timedelta(
        days=5
    )
    start, _ = _compare_msk_day(selected)
    end = start + timedelta(hours=1)
    params = {"target_type": "artist", "ids": ",".join(row["id"] for row in artists)}
    date = selected.isoformat()
    valid = {**params, "date": date, "starts_at": start.isoformat(), "ends_at": end.isoformat()}
    invalid = [
        {**params, "starts_at": start.isoformat(), "ends_at": end.isoformat()},
        {**params, "date": date, "starts_at": start.isoformat()},
        {**params, "date": date, "ends_at": end.isoformat()},
        {**valid, "starts_at": start.replace(tzinfo=None).isoformat()},
        {**valid, "starts_at": start.isoformat().replace("+00:00", "-00:00")},
        {**valid, "starts_at": "not-time"},
        {**valid, "starts_at": end.isoformat()},
        {**valid, "ends_at": (start - timedelta(hours=1)).isoformat()},
        {**valid, "date": (selected + timedelta(days=1)).isoformat()},
        {**valid, "starts_at": "9999-12-31T23:59:59-23:59"},
        {**valid, "starts_at": start.isoformat().replace("+00:00", "+00:60")},
        {**valid, "starts_at": [start.isoformat(), start.isoformat()]},
        {**valid, "ends_at": [end.isoformat(), end.isoformat()]},
        {**valid, "date": [date, date]},
    ]
    today = datetime.now(timezone.utc).astimezone(ZoneInfo("Europe/Moscow")).date()
    current = datetime.now(timezone.utc)
    past = current - timedelta(minutes=1)
    invalid.append({**valid, "date": today.isoformat(), "starts_at": past.isoformat(),
                    "ends_at": (current + timedelta(hours=1)).isoformat()})
    for query in invalid:
        response = client.get("/compare", params=query)
        assert response.status_code == 400, (query, response.text)


@pytest.mark.parametrize("buffer_direction", ["before", "after"])
def test_compare_interval_buffer_guard_and_row_bounds(client, SessionLocal, buffer_direction):
    from sqlalchemy.dialects import postgresql
    from sqlalchemy.orm import Session

    artists = _seed(client, ("Interval buffered", "Interval touching", "Interval own buffer"))["artists"]
    ids = [row["id"] for row in artists]
    selected = datetime.now(timezone.utc).astimezone(ZoneInfo("Europe/Moscow")).date() + timedelta(
        days=5
    )
    day_start, _ = _compare_msk_day(selected)
    start, end = day_start + timedelta(hours=1), day_start + timedelta(hours=2)
    candidates = []
    with SessionLocal() as db:
        for index, artist_id in enumerate(ids):
            candidate = AvailabilitySlot(
                resource_type="artist", resource_id=artist_id, starts_at=start, ends_at=end,
                status="open", buffer_before_min=10 if index == 2 else 0,
            )
            db.add(candidate)
            candidates.append(candidate)
            for j in range(40):
                historical = start - timedelta(days=100 + j)
                db.add(AvailabilitySlot(
                    resource_type="artist", resource_id=artist_id, starts_at=historical,
                    ends_at=historical + timedelta(hours=1), status="busy",
                ))
        # Positive blocker buffer on touching endpoint: conservative unknown.
        db.add(AvailabilitySlot(
            resource_type="artist", resource_id=ids[0],
            starts_at=end if buffer_direction == "before" else start - timedelta(hours=1),
            ends_at=end + timedelta(hours=1) if buffer_direction == "before" else start,
            status="confirmed", buffer_before_min=30 if buffer_direction == "before" else 0,
            buffer_after_min=30 if buffer_direction == "after" else 0,
        ))
        # Zero buffer on same boundary does not overlap.
        db.add(AvailabilitySlot(
            resource_type="artist", resource_id=ids[1], starts_at=end,
            ends_at=end + timedelta(hours=1), status="busy",
        ))
        # Wrong type cannot mask this artist even with buffer.
        db.add(AvailabilitySlot(
            resource_type="hall", resource_id=ids[1], starts_at=end,
            ends_at=end + timedelta(hours=1), status="held", buffer_before_min=30,
        ))
        db.flush()
        expected = candidates[1].id
        db.commit()

    loaded = []
    pg_sql = []

    def on_load(row, _context):
        loaded.append(row.id)

    def on_query(state):
        if state.is_select and "compare_open_candidates" in str(state.statement):
            pg_sql.append(str(state.statement.compile(dialect=postgresql.dialect())))

    event.listen(AvailabilitySlot, "load", on_load)
    event.listen(Session, "do_orm_execute", on_query)
    try:
        response = client.get("/compare", params={
            "target_type": "artist", "ids": ",".join(ids), "date": selected.isoformat(),
            "starts_at": start.isoformat(), "ends_at": end.isoformat(),
        })
    finally:
        event.remove(AvailabilitySlot, "load", on_load)
        event.remove(Session, "do_orm_execute", on_query)
    assert response.status_code == 200, response.text
    assert [c["availability_on_interval"] for c in response.json()["columns"]] == [
        "unknown", "published_open", "unknown",
    ]
    assert loaded == [expected], f"loaded {len(loaded)} instead of 1"
    assert expected not in response.text
    assert len(pg_sql) == 1 and "EXISTS" in pg_sql[0] and "buffer_after_min" in pg_sql[0]
    print(f"{buffer_direction}: loaded {len(loaded)} slot row; PostgreSQL compiled")


def test_compare_interval_requires_confirmed_whole_candidate_horizon(client, SessionLocal):
    artists = _seed(client, ("Interval through exact", "Interval through short"))["artists"]
    ids = [row["id"] for row in artists]
    selected = datetime.now(timezone.utc).astimezone(ZoneInfo("Europe/Moscow")).date() + timedelta(
        days=40
    )
    day_start, _ = _compare_msk_day(selected)
    start, end = day_start + timedelta(hours=1), day_start + timedelta(hours=2)
    with SessionLocal() as db:
        for i, artist_id in enumerate(ids):
            db.get(Artist, artist_id).calendar_confirmed_through = (
                end + timedelta(hours=1) if i == 0 else end
            )
            db.add(AvailabilitySlot(
                resource_type="artist", resource_id=artist_id, starts_at=start,
                ends_at=end + timedelta(hours=1), status="open",
            ))
        db.commit()
    response = client.get("/compare", params={
        "target_type": "artist", "ids": ",".join(ids), "date": selected.isoformat(),
        "starts_at": start.isoformat(), "ends_at": end.isoformat(),
    })
    assert response.status_code == 200, response.text
    assert [c["availability_on_interval"] for c in response.json()["columns"]] == [
        "published_open", "unknown",
    ]


def test_compare_guest_count_same_hall_context_and_legacy(client, SessionLocal):
    from sqlalchemy.dialects import postgresql
    from sqlalchemy.orm import Session

    owner = register(client, "compare-guest-venue@booker.test", "Guest test")
    headers = auth_header(owner["token"])
    org = client.post("/orgs", json={"name": "Guest test", "kind": "venue"}, headers=headers).json()
    selected = datetime.now(timezone.utc).astimezone(ZoneInfo("Europe/Moscow")).date() + timedelta(
        days=5
    )
    start, _ = _compare_msk_day(selected)
    start += timedelta(hours=2)
    end = start + timedelta(hours=2)
    venues = []
    hall_ids = []
    for first_capacity, second_capacity in ((120, 50), (90, 90), (120, 50)):
        venue = client.post("/venues", headers=headers, json={
            "organization_id": org["id"], "name": f"Guest venue {len(venues)}",
            "capacity": first_capacity,
        }).json()
        extra = client.post(f"/venues/{venue['id']}/halls", headers=headers, json={
            "name": "Second hall", "capacity": second_capacity,
        })
        assert extra.status_code == 200, extra.text
        both = [venue["hall_id"], extra.json()["id"]]
        for hall in both:
            slot = client.post("/slots", headers=headers, json={
                "resource_type": "hall", "resource_id": hall,
                "starts_at": (start + timedelta(days=7)).isoformat(),
                "ends_at": (end + timedelta(days=7)).isoformat(),
            })
            assert slot.status_code == 200, slot.text
        publish_venue(client, owner, venue["id"])
        venues.append(venue["id"])
        hall_ids.append(both)

    expected_loaded = set()
    with SessionLocal() as db:
        # Legacy venue total must never be used as guest capacity evidence.
        db.get(Venue, venues[1]).capacity = 1000
        for index, pair in enumerate(hall_ids):
            for hall in pair:
                slot = AvailabilitySlot(
                    resource_type="hall", resource_id=hall,
                    starts_at=start, ends_at=end, status="open",
                )
                db.add(slot)
                db.flush()
                if index in (0, 2) and hall == pair[0]:
                    expected_loaded.add(slot.id)
                for day in range(30):
                    old = start - timedelta(days=100 + day)
                    db.add(AvailabilitySlot(
                        resource_type="hall", resource_id=hall,
                        starts_at=old, ends_at=old + timedelta(hours=1), status="busy",
                    ))
        for hall in (hall_ids[0][0], hall_ids[2][1]):
            blocker = AvailabilitySlot(
                resource_type="hall", resource_id=hall,
                starts_at=start, ends_at=end, status="held",
            )
            db.add(blocker)
            db.flush()
            if hall == hall_ids[0][0]:
                expected_loaded.add(blocker.id)
        db.commit()

    params = {"target_type": "venue", "ids": ",".join(venues)}
    legacy = client.get("/compare", params=params).json()
    assert "guest_count" not in legacy and "guest_fit" not in legacy["detail_fields"]
    assert [c["capacity"] for c in legacy["columns"]] == [120, 90, 120]
    loaded = []

    def on_load(row, _context):
        loaded.append(row.id)

    event.listen(AvailabilitySlot, "load", on_load)
    try:
        count = client.get("/compare", params={**params, "guest_count": "120"})
    finally:
        event.remove(AvailabilitySlot, "load", on_load)
    assert loaded == []
    assert count.status_code == 200, count.text
    body = count.json()
    assert body["guest_count"] == 120 and body["detail_fields"][-1] == "guest_fit"
    assert [c["guest_fit"] for c in body["columns"]] == ["recorded_fit", "unknown", "recorded_fit"]
    assert "availability_date" not in body
    assert [{k: v for k, v in c.items() if k != "guest_fit"} for c in body["columns"]] == legacy["columns"]

    day_params = {**params, "date": selected.isoformat()}
    interval_params = {**day_params, "starts_at": start.isoformat(), "ends_at": end.isoformat()}
    day = client.get("/compare", params=day_params).json()
    assert [c["availability_on_date"] for c in day["columns"]] == ["published_open"] * 3
    interval = client.get("/compare", params=interval_params).json()
    assert [c["availability_on_interval"] for c in interval["columns"]] == ["published_open"] * 3
    pg_sql = []

    def on_query(state):
        if state.is_select and "compare_open_candidates" in str(state.statement):
            pg_sql.append(str(state.statement.compile(dialect=postgresql.dialect())))

    for context in (day_params, interval_params):
        loaded.clear()
        pg_sql.clear()
        event.listen(AvailabilitySlot, "load", on_load)
        event.listen(Session, "do_orm_execute", on_query)
        try:
            combined = client.get("/compare", params={**context, "guest_count": "120"})
        finally:
            event.remove(AvailabilitySlot, "load", on_load)
            event.remove(Session, "do_orm_execute", on_query)
        assert combined.status_code == 200, combined.text
        data = combined.json()
        assert data["guest_count"] == 120 and data["availability_date"] == selected.isoformat()
        assert data["detail_fields"][-1] == "guest_fit"
        assert "availability_on_date" not in data["detail_fields"]
        assert "availability_on_interval" not in data["detail_fields"]
        assert [c["guest_fit"] for c in data["columns"]] == ["unknown", "unknown", "published_fit"]
        assert all("availability_on_date" not in c and "availability_on_interval" not in c for c in data["columns"])
        assert set(loaded) == expected_loaded and len(loaded) == 3
        assert len(pg_sql) == 1
        print(f"guest context {'interval' if context == interval_params else 'day'}: "
              f"loaded {len(loaded)} rows; PostgreSQL compiled")
        assert all(hall not in combined.text for pair in hall_ids for hall in pair)
        assert all(slot not in combined.text for slot in expected_loaded)
        if context == interval_params:
            assert data["availability_starts_at"] == start.isoformat().replace("+00:00", "Z")
            assert data["availability_ends_at"] == end.isoformat().replace("+00:00", "Z")

    # Source tags must not elevate research/synthetic/imported public profiles.
    for field, value in (
        ("listing_origin", "seed"), ("availability_mode", "research"),
        ("availability_mode", "synthetic"), ("source_type", "automated_import"),
    ):
        with SessionLocal() as db:
            venue = db.get(Venue, venues[2])
            original = getattr(venue, field)
            setattr(venue, field, value)
            db.commit()
        for context in (params, day_params, interval_params):
            response = client.get("/compare", params={**context, "guest_count": "120"})
            assert response.status_code == 200, response.text
            assert response.json()["columns"][2]["guest_fit"] == "unknown"
        with SessionLocal() as db:
            setattr(db.get(Venue, venues[2]), field, original)
            db.commit()

    with SessionLocal() as db:
        db.get(Venue, venues[2]).is_claimed = False
        db.commit()
    hidden = client.get("/compare", params={**params, "guest_count": "120"})
    assert hidden.status_code == 404 and set(hidden.json()) == {"detail"}


def test_compare_guest_count_strict_validation_and_artist_rejected(client):
    params = {"target_type": "venue", "ids": "unknown,missing"}
    for value in ("", "0", "-1", "+1", "01", "1.5", "1e2", " 1", "1 ",
                  "2147483648", "9" * 5000, ["120", "120"]):
        response = client.get("/compare", params={**params, "guest_count": value})
        assert response.status_code == 400, (value, response.text)
    for valid in ("1", "2147483647"):
        response = client.get("/compare", params={**params, "guest_count": valid})
        assert response.status_code == 404
    response = client.get("/compare", params={
        "target_type": "artist", "ids": "unknown,missing", "guest_count": "120",
    })
    assert response.status_code == 400
