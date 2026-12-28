"""Venue cabinet's existing tariff PATCH/DELETE contract."""

from datetime import datetime, timedelta, timezone

import pytest

from booker_api.models import TeamMember
from tests.conftest import auth_header, publish_venue, register


def _post(client, path, body, user):
    res = client.post(path, json=body, headers=auth_header(user["token"]))
    assert res.status_code == 200, res.text
    return res.json()


def _venue_owner(client, suffix="owner"):
    owner = register(client, f"venue-tariff-{suffix}@booker.test", "Площадка")
    org = _post(client, "/orgs", {"name": "Площадка", "kind": "venue"}, owner)
    venue = _post(
        client, "/venues", {"organization_id": org["id"], "name": "Зал", "capacity": 100}, owner
    )
    return owner, org, venue


def _tariff(client, owner, venue, title="Вечер", amount=150000):
    return _post(
        client, f"/venues/{venue['id']}/tariffs",
        {"title": title, "honorarium_rub": amount}, owner,
    )["id"]


def _profile(client, venue, user=None):
    res = client.get(f"/venues/{venue['id']}", headers=auth_header(user["token"]) if user else {})
    assert res.status_code == 200, res.text
    return res.json()


def test_venue_tariff_patch_delete_maintains_publication_and_existing_offer_snapshot(client):
    owner, _, venue = _venue_owner(client)
    tariff_id = _tariff(client, owner, venue)
    other_id = _tariff(client, owner, venue, "День", 210000)
    starts = (datetime.now(timezone.utc) + timedelta(days=45)).replace(microsecond=0)
    slot = _post(client, "/slots", {
        "resource_type": "hall", "resource_id": venue["hall_id"],
        "starts_at": starts.isoformat(), "ends_at": (starts + timedelta(hours=5)).isoformat(),
    }, owner)
    publish_venue(client, owner, venue["id"], add_tariff=False)
    original_public = _profile(client, venue)
    assert sorted(t["honorarium_rub"] for t in original_public["tariffs"]) == [150000, 210000]

    customer = register(client, "venue-tariff-customer@booker.test", "Заказчик")
    cust_org = _post(client, "/orgs", {"name": "Заказчик", "kind": "customer"}, customer)
    event = _post(client, "/events", {
        "organization_id": cust_org["id"], "title": "Вечер", "event_date": starts.isoformat(),
        "guest_count": 60, "budget_rub": 300000,
    }, customer)
    req = _post(client, f"/events/{event['id']}/requests", {
        "resource_type": "venue", "resource_id": venue["id"],
    }, customer)
    offer = _post(client, f"/requests/{req['id']}/offers", {
        "honorarium_rub": 150000, "slot_id": slot["id"], "terms": "Зал на пять часов",
    }, owner)
    room_url = f"/deal-room/{offer['booking_id']}"
    customer_headers = auth_header(customer["token"])
    initial_room = client.get(room_url, headers=customer_headers)
    assert initial_room.status_code == 200, initial_room.text

    headers = auth_header(owner["token"])
    path = f"/venues/{venue['id']}/tariffs/{tariff_id}"
    patched = client.patch(path, json={"title": "  Вечер до 23:00  ", "honorarium_rub": 190000}, headers=headers)
    assert patched.status_code == 200, patched.text
    expected = {"id": tariff_id, "title": "Вечер до 23:00", "honorarium_rub": 190000}
    assert patched.json() == expected
    assert expected in _profile(client, venue)["tariffs"]
    assert {**expected, "public_package": None} in _profile(client, venue, owner)["tariffs"]

    deleted = client.delete(path, headers=headers)
    assert deleted.status_code == 204, deleted.text
    assert deleted.content == b""
    assert _profile(client, venue)["tariffs"] == [{"id": other_id, "title": "День", "honorarium_rub": 210000}]
    assert client.delete(path, headers=headers).status_code == 404

    assert client.delete(f"/venues/{venue['id']}/tariffs/{other_id}", headers=headers).status_code == 204
    assert client.get(f"/venues/{venue['id']}").status_code == 404
    assert client.get(f"/catalog/public-status/venue/{venue['id']}").status_code == 404
    preview = _profile(client, venue, owner)
    assert preview["tariffs"] == []
    assert preview["publication_enabled"] is True
    assert preview["publication_eligible"] is False
    assert "tariff" in preview["publication_reason_codes"]
    assert preview["halls"] == original_public["halls"]

    final_room = client.get(room_url, headers=customer_headers)
    assert final_room.status_code == 200, final_room.text
    for key in ("quote", "offer_versions", "status", "contract", "payment"):
        assert final_room.json()[key] == initial_room.json()[key]
    assert final_room.json()["payment"] is None


def test_venue_tariff_patch_validation_is_atomic(client):
    owner, _, venue = _venue_owner(client)
    tariff_id = _tariff(client, owner, venue)
    path = f"/venues/{venue['id']}/tariffs/{tariff_id}"
    headers = auth_header(owner["token"])
    original = _profile(client, venue, owner)["tariffs"]
    for body, status in (
        ({}, 400), ({"title": "  "}, 422), ({"title": None}, 422),
        ({"title": 123}, 422), ({"title": "x" * 256}, 422),
        ({"honorarium_rub": 0}, 422), ({"honorarium_rub": -1}, 422),
        ({"honorarium_rub": None}, 422), ({"honorarium_rub": True}, 422),
        ({"honorarium_rub": 1.5}, 422), ({"honorarium_rub": 2**31}, 422),
        ({"hours": 2}, 422), ({"title": "Новый", "hours": 4}, 422),
        ({"venue_id": venue["id"]}, 422), ({"id": tariff_id}, 422),
        ({"title": "Не сохранять", "honorarium_rub": 0}, 422),
    ):
        res = client.patch(path, json=body, headers=headers)
        assert res.status_code == status, (body, res.text)
        assert _profile(client, venue, owner)["tariffs"] == original

    assert client.patch(path, json={"title": "День"}, headers=headers).status_code == 200
    assert client.patch(path, json={"honorarium_rub": 100000}, headers=headers).status_code == 200
    assert _profile(client, venue, owner)["tariffs"] == [
        {"id": tariff_id, "title": "День", "honorarium_rub": 100000, "public_package": None},
    ]


@pytest.mark.parametrize("method", ["PATCH", "DELETE"])
def test_venue_tariff_patch_delete_preserves_writer_and_target_scope(client, method):
    owner, org, venue = _venue_owner(client)
    tariff_id = _tariff(client, owner, venue)
    path = f"/venues/{venue['id']}/tariffs/{tariff_id}"
    other, _, other_venue = _venue_owner(client, "other")
    other_tariff = _tariff(client, other, other_venue)
    manager = register(client, "venue-tariff-manager@booker.test", "Менеджер")
    viewer = register(client, "venue-tariff-viewer@booker.test", "Просмотр")
    with client.app.state.SessionLocal() as db:
        for user, role in ((manager, "manager"), (viewer, "viewer")):
            db.add(TeamMember(user_id=user["user_id"], organization_id=org["id"], role=role))
        db.commit()

    original = _profile(client, venue, owner)["tariffs"]
    other_original = _profile(client, other_venue, other)["tariffs"]
    kwargs = {"json": {"honorarium_rub": 1}} if method == "PATCH" else {}
    for user in (other, viewer):
        assert client.request(method, path, headers=auth_header(user["token"]), **kwargs).status_code == 403
    assert client.request(method, path, **kwargs).status_code == 401
    assert client.request(method, f"/venues/{venue['id']}/tariffs/{other_tariff}", headers=auth_header(owner["token"]), **kwargs).status_code == 404
    assert client.request(method, f"/venues/{other_venue['id']}/tariffs/{tariff_id}", headers=auth_header(other["token"]), **kwargs).status_code == 404
    assert client.request(method, f"/venues/{venue['id']}/tariffs/missing", headers=auth_header(owner["token"]), **kwargs).status_code == 404
    assert _profile(client, venue, owner)["tariffs"] == original
    assert _profile(client, other_venue, other)["tariffs"] == other_original

    if method == "PATCH":
        assert client.patch(path, json={"honorarium_rub": 125000}, headers=auth_header(manager["token"])).status_code == 200
        assert _profile(client, venue, owner)["tariffs"][0]["honorarium_rub"] == 125000
    else:
        assert client.delete(path, headers=auth_header(manager["token"])).status_code == 204
        assert _profile(client, venue, owner)["tariffs"] == []
    assert _profile(client, other_venue, other)["tariffs"] == other_original
