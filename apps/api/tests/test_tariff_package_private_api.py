"""Explicit private tariff package editing, never public until separately approved."""

import json
from datetime import datetime, timedelta, timezone

import pytest

from booker_api.models import ArtistTariff, Payment, TeamMember, VenueTariff
from tests.conftest import auth_header, publish_artist, publish_venue, register
from tests.test_admin import _promote_admin
from tests.test_contract_draft_ack import _issue
from tests.totp_helpers import TEST_TOTP_SECRET

VALUE = {
    "version": 1,
    "tariff_unit": "event",
    "items": [{"category": "sound", "label": "Тестовый микшер", "fulfilment": "included"}],
}
GENERIC_ERROR = {"detail": "Некорректные данные пакета тарифа"}


def _post(client, path, body, user):
    res = client.post(path, json=body, headers=auth_header(user["token"]))
    assert res.status_code == 200, res.text
    return res.json()


def _supplier(client, role, suffix="one"):
    owner = register(client, f"package-{role}-{suffix}@booker.test", "Владелец")
    org = _post(client, "/orgs", {"name": "Синтетическая организация", "kind": role}, owner)
    path = "/artists" if role == "artist" else "/venues"
    profile = _post(client, path, {"organization_id": org["id"], "name": "Тестовый профиль"}, owner)
    return owner, org, profile, f"{path}/{profile['id']}"


def _publish(client, role, owner, profile):
    start = datetime.now(timezone.utc) + timedelta(days=45)
    _post(
        client,
        "/slots",
        {
            "resource_type": "artist" if role == "artist" else "hall",
            "resource_id": profile["id"] if role == "artist" else profile["hall_id"],
            "starts_at": start.isoformat(),
            "ends_at": (start + timedelta(hours=4)).isoformat(),
        },
        owner,
    )
    (publish_artist if role == "artist" else publish_venue)(
        client, owner, profile["id"], add_tariff=False
    )


def _read(client, path, user=None):
    response = client.get(path, headers=auth_header(user["token"]) if user else {})
    assert response.status_code == 200, response.text
    return response


def _tariff(client, path, user=None, tariff_id=None):
    tariffs = _read(client, path, user).json()["tariffs"]
    return next(t for t in tariffs if tariff_id is None or t["id"] == tariff_id)


def _model(role):
    return ArtistTariff if role == "artist" else VenueTariff


def _stored(client, role, tariff_id):
    with client.app.state.SessionLocal() as db:
        row = db.get(_model(role), tariff_id)
        return row.title, row.honorarium_rub, row.public_package_json


def _seed_raw(client, role, tariff_id, raw):
    with client.app.state.SessionLocal() as db:
        db.get(_model(role), tariff_id).public_package_json = raw
        db.commit()


@pytest.mark.parametrize("role", ["artist", "venue"])
def test_create_package_is_visible_only_to_real_org_writers(client, role):
    owner, org, profile, path = _supplier(client, role)
    created = _post(
        client,
        f"{path}/tariffs",
        {
            "title": "Пакет",
            "honorarium_rub": 100000,
            "public_package": VALUE,
        },
        owner,
    )
    tariff_id = created["id"]
    owner_read = _read(client, path, owner)
    assert owner_read.json()["tariffs"][0]["public_package"] == VALUE
    assert "no-store" in owner_read.headers["cache-control"]
    assert json.loads(_stored(client, role, tariff_id)[2]) == VALUE

    users = {
        r: register(client, f"package-{role}-{r}@booker.test", r)
        for r in ("viewer", "admin", "manager", "outsider")
    }
    with client.app.state.SessionLocal() as db:
        for member_role in ("viewer", "admin", "manager"):
            db.add(
                TeamMember(
                    organization_id=org["id"],
                    user_id=users[member_role]["user_id"],
                    role=member_role,
                )
            )
        db.commit()
    platform_admin = _promote_admin(
        client, f"package-{role}-platform@booker.test", totp=TEST_TOTP_SECRET
    )
    _publish(client, role, owner, profile)
    for nonwriter in (None, users["viewer"], users["outsider"], platform_admin):
        row = _tariff(client, path, nonwriter, tariff_id)
        assert set(row) == {"id", "title", "honorarium_rub"}
    for writer in (owner, users["admin"], users["manager"]):
        assert _tariff(client, path, writer, tariff_id)["public_package"] == VALUE
    changed = {**VALUE, "duration_minutes": 180}
    assert (
        client.patch(
            f"{path}/tariffs/{tariff_id}",
            json={"public_package": changed},
            headers=auth_header(users["manager"]["token"]),
        ).status_code
        == 200
    )
    assert _tariff(client, path, owner, tariff_id)["public_package"] == changed
    changed = {**changed, "tariff_unit": "day"}
    assert (
        client.patch(
            f"{path}/tariffs/{tariff_id}",
            json={"public_package": changed},
            headers=auth_header(users["admin"]["token"]),
        ).status_code
        == 200
    )

    for user in (users["viewer"], users["outsider"], platform_admin):
        headers = {**auth_header(user["token"]), "X-Booker-Org": org["id"]}
        assert (
            client.patch(
                f"{path}/tariffs/{tariff_id}", json={"public_package": None}, headers=headers
            ).status_code
            == 403
        )
        assert (
            client.post(
                f"{path}/tariffs",
                json={
                    "title": "Не разрешено",
                    "honorarium_rub": 1,
                    "public_package": VALUE,
                },
                headers=headers,
            ).status_code
            == 403
        )
    assert (
        client.patch(f"{path}/tariffs/{tariff_id}", json={"public_package": None}).status_code
        == 401
    )
    assert len(_read(client, path, owner).json()["tariffs"]) == 1
    assert _tariff(client, path, owner, tariff_id)["public_package"] == changed
    catalog = client.get("/catalog/search", params={"city": "Москва"})
    assert catalog.status_code == 200
    assert "public_package" not in catalog.text and "Тестовый микшер" not in catalog.text


@pytest.mark.parametrize("role", ["artist", "venue"])
def test_patch_omission_preserves_bytes_null_clears_and_invalid_is_atomic(client, role):
    owner, _, _, path = _supplier(client, role)
    tariff_id = _post(
        client, f"{path}/tariffs", {"title": "Старый", "honorarium_rub": 80000}, owner
    )["id"]
    target = f"{path}/tariffs/{tariff_id}"
    headers = auth_header(owner["token"])
    assert _tariff(client, path, owner, tariff_id)["public_package"] is None

    raw = '{"version": 1, "tariff_unit": "day"}'
    _seed_raw(client, role, tariff_id, raw)
    assert (
        client.patch(
            target, json={"title": "Новый", "honorarium_rub": 90000}, headers=headers
        ).status_code
        == 200
    )
    assert _stored(client, role, tariff_id) == ("Новый", 90000, raw)

    for invalid in (
        "секретный текст",
        {"version": 2},
        {"version": 1, "private_url": "не раскрывать"},
        {"version": 1, "duration_minutes": True},
        {"version": 1, "items": [{"category": "sound", "label": " ", "fulfilment": "included"}]},
        {
            "version": 1,
            "items": [
                {
                    "category": "sound",
                    "label": "Дорого",
                    "fulfilment": "paid_extra",
                    "extra_amount_rub": 1,
                }
            ],
        },
    ):
        response = client.patch(
            target,
            json={
                "title": "Не менять",
                "honorarium_rub": 1,
                "public_package": invalid,
            },
            headers=headers,
        )
        assert response.status_code == 422 and response.json() == GENERIC_ERROR
        assert _stored(client, role, tariff_id) == ("Новый", 90000, raw)
        response = client.post(
            f"{path}/tariffs",
            json={
                "title": "Не создавать",
                "honorarium_rub": 1,
                "public_package": invalid,
            },
            headers=headers,
        )
        assert response.status_code == 422 and response.json() == GENERIC_ERROR
    assert len(_read(client, path, owner).json()["tariffs"]) == 1
    invalid_legacy = client.patch(
        target, json={"title": None, "public_package": VALUE}, headers=headers
    )
    assert invalid_legacy.status_code == 422
    assert _stored(client, role, tariff_id) == ("Новый", 90000, raw)

    assert client.patch(target, json={"public_package": VALUE}, headers=headers).status_code == 200
    assert _tariff(client, path, owner, tariff_id)["public_package"] == VALUE
    assert client.patch(target, json={"public_package": None}, headers=headers).status_code == 200
    assert _stored(client, role, tariff_id) == ("Новый", 90000, None)
    assert _tariff(client, path, owner, tariff_id)["public_package"] is None

    # Non-null but unknown stored data must never look like confirmed absence.
    for malformed in ("not json", '{"version":2}', '{"version":1,"version":1}'):
        _seed_raw(client, role, tariff_id, malformed)
        assert "public_package" not in _tariff(client, path, owner, tariff_id)
        assert (
            client.patch(target, json={"honorarium_rub": 95000}, headers=headers).status_code == 200
        )
        assert _stored(client, role, tariff_id)[2] == malformed
    assert client.patch(target, json={"public_package": None}, headers=headers).status_code == 200
    assert _tariff(client, path, owner, tariff_id)["public_package"] is None


@pytest.mark.parametrize("role", ["artist", "venue"])
def test_platform_admin_legacy_edit_still_works_but_package_write_requires_membership(client, role):
    owner, _, _, path = _supplier(client, role)
    tariff_id = _post(
        client, f"{path}/tariffs", {"title": "Старый", "honorarium_rub": 80000}, owner
    )["id"]
    raw = json.dumps(VALUE, ensure_ascii=False)
    _seed_raw(client, role, tariff_id, raw)
    admin = _promote_admin(
        client, f"package-{role}-legacy-admin@booker.test", totp=TEST_TOTP_SECRET
    )
    headers = auth_header(admin["token"])
    target = f"{path}/tariffs/{tariff_id}"
    # Privileged legacy private preview still exists, but package is omitted.
    data = _read(client, path, admin).json()
    assert "publication_enabled" in data
    assert "public_package" not in data["tariffs"][0]
    assert client.patch(target, json={"honorarium_rub": 81000}, headers=headers).status_code == 200
    assert _stored(client, role, tariff_id) == ("Старый", 81000, raw)
    assert client.patch(target, json={"public_package": None}, headers=headers).status_code == 403
    assert (
        client.post(
            f"{path}/tariffs",
            json={
                "title": "Запрещено",
                "honorarium_rub": 1,
                "public_package": None,
            },
            headers=headers,
        ).status_code
        == 403
    )
    assert _stored(client, role, tariff_id)[2] == raw


def test_venue_package_hall_must_match_exact_venue_without_existence_disclosure(client):
    owner, org, venue, path = _supplier(client, "venue")
    another = _post(
        client, "/venues", {"organization_id": org["id"], "name": "Вторая площадка"}, owner
    )
    _, _, foreign, _ = _supplier(client, "venue", "foreign")
    valid = {"version": 1, "venue": {"hall_id": venue["hall_id"], "guest_limit": 50}}
    tariff_id = _post(
        client,
        f"{path}/tariffs",
        {
            "title": "Вечер",
            "honorarium_rub": 80000,
            "public_package": valid,
        },
        owner,
    )["id"]
    target = f"{path}/tariffs/{tariff_id}"
    headers = auth_header(owner["token"])
    assert _tariff(client, path, owner, tariff_id)["public_package"] == valid
    assert client.patch(target, json={"public_package": valid}, headers=headers).status_code == 200
    assert _tariff(client, path, owner, tariff_id)["public_package"] == valid
    before = _stored(client, "venue", tariff_id)
    for hall_id in (another["hall_id"], foreign["hall_id"], "missing-hall"):
        invalid = {"version": 1, "venue": {"hall_id": hall_id}}
        response = client.patch(
            target, json={"public_package": invalid, "honorarium_rub": 1}, headers=headers
        )
        assert response.status_code == 422 and response.json() == GENERIC_ERROR
        assert _stored(client, "venue", tariff_id) == before
        response = client.post(
            f"{path}/tariffs",
            json={
                "title": "Не создавать",
                "honorarium_rub": 1,
                "public_package": invalid,
            },
            headers=headers,
        )
        assert response.status_code == 422 and response.json() == GENERIC_ERROR
        raw = json.dumps(invalid)
        _seed_raw(client, "venue", tariff_id, raw)
        assert "public_package" not in _tariff(client, path, owner, tariff_id)
        assert client.patch(target, json={"title": "Вечер"}, headers=headers).status_code == 200
        assert _stored(client, "venue", tariff_id)[2] == raw
        _seed_raw(client, "venue", tariff_id, before[2])
    assert len(_read(client, path, owner).json()["tariffs"]) == 1


def test_existing_technical_contract_and_offer_snapshot_not_changed_by_package_edit(client):
    ctx, contract = _issue(client)
    owner = ctx["owner"]
    path = f"/artists/{ctx['artist']['id']}"
    tariff_id = _tariff(client, path, owner)["id"]
    headers = auth_header(owner["token"])
    target = f"{path}/tariffs/{tariff_id}"
    room_path = f"/deal-room/{ctx['booking_id']}"
    before = _read(client, room_path, ctx["customer"]).json()
    assert before["contract"]["body_sha256"] == contract["body_sha256"]
    assert before["contract"]["body"] == contract["body"]
    for value in (VALUE, None):
        assert (
            client.patch(target, json={"public_package": value}, headers=headers).status_code == 200
        )
        after = _read(client, room_path, ctx["customer"]).json()
        for key in (
            "quote",
            "offer_versions",
            "contract",
            "status",
            "payment",
            "payment_obligations",
        ):
            assert after[key] == before[key]
        assert after["payment"] is None
    with client.app.state.SessionLocal() as db:
        assert db.query(Payment).filter_by(booking_id=ctx["booking_id"]).count() == 0
