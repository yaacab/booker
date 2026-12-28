"""Consent is private until public projection is deliberately activated.

Only synthetic identities and database-local shortlist links are used.
"""

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from booker_api.models import Booking, Payment
from tests.conftest import auth_header, publish_artist, publish_venue, register
from tests.test_tariff_package_disclosure_api import _approve, _preview, _put
from tests.test_tariff_package_private_api import _post, _read, _supplier

MSK = ZoneInfo("Europe/Moscow")
PRIVATE_MARKER = "synthetic-private-package-only"
FORBIDDEN_KEYS = {
    "public_package", "published_package", "public_package_json",
    "package_disclosure_sha256", "package_disclosure_revision",
    "preview_digest", "revision", "stored_digest", "stored_revision",
}


def _keys(value):
    if isinstance(value, dict):
        for key, child in value.items():
            yield key
            yield from _keys(child)
    elif isinstance(value, list):
        for child in value:
            yield from _keys(child)


def _check_public(response, private_values):
    assert response.status_code == 200, response.text
    assert FORBIDDEN_KEYS.isdisjoint(_keys(response.json()))
    assert PRIVATE_MARKER not in response.text
    assert all(value not in response.text for value in private_values if value)
    return response.json()


def _supplier_for_search(client, role, suffix, start, prices):
    owner, org, profile, path = _supplier(client, role, suffix=suffix)
    ids = [
        _post(client, f"{path}/tariffs", {"title": title, "honorarium_rub": price}, owner)["id"]
        for title, price in prices
    ]
    _post(client, "/slots", {
        "resource_type": "artist" if role == "artist" else "hall",
        "resource_id": profile["id"] if role == "artist" else profile["hall_id"],
        "starts_at": start.isoformat(),
        "ends_at": (start + timedelta(hours=4)).isoformat(),
    }, owner)
    (publish_artist if role == "artist" else publish_venue)(
        client, owner, profile["id"], add_tariff=False,
    )
    return owner, org, profile, path, ids


@pytest.mark.parametrize("role", ["artist", "venue"])
def test_private_consent_never_enriches_public_catalog_compare_or_share(client, role):
    start = (datetime.now(MSK) + timedelta(days=7)).replace(hour=12, minute=0, second=0, microsecond=0)
    owner, _, profile, path, tariffs = _supplier_for_search(
        client, role, "target", start, [("Состав пакета", 100000), ("Базовый тариф", 72500)],
    )
    _, _, other, _, _ = _supplier_for_search(
        client, role, "comparison", start, [("Другой тариф", 180000)],
    )
    target = f"{path}/tariffs/{tariffs[0]}"
    customer = register(client, f"public-surface-{role}@booker.test", "Тестовый заказчик")
    customer_org = _post(client, "/orgs", {"name": "Клиент теста", "kind": "customer"}, customer)
    customer_headers = auth_header(customer["token"])
    ids = [profile["id"], other["id"]]
    favorites = []
    for profile_id in ids:
        response = client.post("/favorites", json={
            "organization_id": customer_org["id"], "target_type": role, "target_id": profile_id,
        }, headers=customer_headers)
        assert response.status_code == 201, response.text
        favorites.append(response.json()["id"])
    share = client.post("/shortlists", json={
        "organization_id": customer_org["id"], "target_type": role, "favorite_ids": favorites,
    }, headers=customer_headers)
    assert share.status_code == 201, share.text
    share_path = f"/shared/{share.json()['token']}"
    private_values = set()
    routes = {
        "profile": (path, {}),
        "search": ("/catalog/search", {"kind": role, "budget_max": 200000}),
        "page": ("/catalog/search-page", {"kind": role, "budget_max": 200000, "limit": 24}),
        "index": ("/catalog/public-index", {}),
        "compare": ("/compare", {
            "target_type": role, "ids": ",".join(ids), "date": start.date().isoformat(),
        }),
        "share": (share_path, {}),
    }

    def public_snapshot():
        output = {}
        for name, (endpoint, params) in routes.items():
            anonymous = client.get(endpoint, params=params)
            foreign = client.get(endpoint, params=params, headers=customer_headers)
            output[name] = _check_public(anonymous, private_values)
            assert _check_public(foreign, private_values) == output[name]
        status = client.get(f"/catalog/public-status/{role}/{profile['id']}")
        assert status.status_code == 204 and not status.content
        return output

    baseline = public_snapshot()
    key = "items" if role == "artist" else "venues"
    for surface in ("search", "page"):
        assert {row["id"] for row in baseline[surface][key]} == set(ids)
        row = next(row for row in baseline[surface][key] if row["id"] == profile["id"])
        assert row["open_slots"] == 1 and row["next_open_at"] == start.isoformat()
        assert sorted(t["honorarium_rub"] for t in row["tariffs"]) == [72500, 100000]
    assert {item["id"] for item in baseline["index"]["items"]} == set(ids)
    assert [column["id"] for column in baseline["compare"]["columns"]] == ids
    assert [column["honorarium_hint"] for column in baseline["compare"]["columns"]] == [
        "от 72 500 ₽", "от 180 000 ₽",
    ]
    assert all(column["availability_on_date"] == "published_open" for column in baseline["compare"]["columns"])
    assert {item["target_id"] for item in baseline["share"]["items"]} == set(ids)
    assert len(baseline["profile"]["slots"]) == 1

    package = {
        "version": 1,
        "items": [{"category": "sound", "label": PRIVATE_MARKER, "fulfilment": "included", "quantity": 2}],
        **({"venue": {"hall_id": profile["hall_id"]}} if role == "venue" else {}),
    }

    def edit_package(value):
        result = client.patch(target, json={"public_package": value}, headers=auth_header(owner["token"]))
        assert result.status_code == 200, result.text
        profile_response = _read(client, path, owner)
        assert "no-store" in profile_response.headers["cache-control"]
        own = next(t for t in profile_response.json()["tariffs"] if t["id"] == tariffs[0])
        assert own == {
            "id": tariffs[0], "title": "Состав пакета", "honorarium_rub": 100000, "public_package": value,
        }
        review = _preview(client, target, owner)
        assert review["enabled"] is False and review["preview"]["public_package"] == value
        private_values.update((review["preview_digest"], review["revision"]))
        assert public_snapshot() == baseline

    def approve():
        review = _preview(client, target, owner)
        assert review["preview_digest"] is not None and review["enabled"] is False
        private_values.add(review["preview_digest"])
        private_values.add(review["revision"])
        assert _approve(client, target, owner, review).status_code == 200
        enabled = _preview(client, target, owner)
        assert enabled["enabled"] is True and enabled["revision"] != review["revision"]
        private_values.add(enabled["revision"])
        private_read = _read(client, path, owner)
        assert "no-store" in private_read.headers["cache-control"]
        own = next(t for t in private_read.json()["tariffs"] if t["id"] == tariffs[0])
        assert own == enabled["preview"]
        assert public_snapshot() == baseline
        return enabled

    edit_package(package)
    first = approve()
    assert _put(client, target, owner, {"enabled": False}).status_code == 200
    revoked = _preview(client, target, owner)
    assert revoked["enabled"] is False and revoked["revision"] != first["revision"]
    private_values.add(revoked["revision"])
    assert public_snapshot() == baseline

    second = approve()
    changed = {**package, "items": [{**package["items"][0], "quantity": 3}]}
    edit_package(changed)
    edit_package(package)
    reverted = _preview(client, target, owner)
    assert reverted["enabled"] is False
    assert reverted["preview_digest"] == second["preview_digest"]
    assert reverted["revision"] != second["revision"]
    private_values.add(reverted["revision"])
    assert _approve(client, target, owner, second).status_code == 409
    assert public_snapshot() == baseline
    approve()
    with client.app.state.SessionLocal() as db:
        assert db.query(Booking).count() == db.query(Payment).count() == 0
