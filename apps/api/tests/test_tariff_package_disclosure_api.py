"""Private explicit disclosure control; no public projection or payment action."""

import json
import os
from uuid import uuid4

import pytest
from sqlalchemy import create_engine
from sqlalchemy.pool import StaticPool

from booker_api.db import Base, enable_sqlite_foreign_keys, ensure_sqlite_columns
from booker_api.legal_registry import seed_draft_versions
from booker_api.models import AuditLog, Payment, TeamMember
from booker_api.routers import catalog
from booker_api.tariff_package_disclosure import tariff_package_disclosure_digest
from tests.conftest import auth_header, register
from tests.postgres_harness import isolated_postgres_schema
from tests.test_admin import _promote_admin
from tests.test_contract_draft_ack import _issue
from tests.test_tariff_package_private_api import VALUE, _model, _post, _publish, _read, _supplier
from tests.totp_helpers import TEST_TOTP_SECRET

CONFLICT = {"detail": "Пакет тарифа изменился или недоступен"}


@pytest.fixture
def engine(tmp_path, request):
    """Disposable SQLite or dedicated guarded PG schema for hosted CAS proof."""
    from sqlalchemy.orm import Session

    if request.node.get_closest_marker("postgres_integration"):
        from alembic import command

        dsn = os.environ.get("TEST_POSTGRES_DSN")
        if not dsn:
            pytest.skip("Dedicated PostgreSQL fixture required")
        with isolated_postgres_schema(dsn) as (engine, config, _):
            command.upgrade(config, "head")
            with Session(engine) as db:
                seed_draft_versions(db)
                db.commit()
            yield engine
        return

    race = request.node.name.startswith(("test_cas_", "test_meaningful_patch_"))
    url = f"sqlite:///{tmp_path / 'disclosure-test.db'}" if race else "sqlite://"
    options = {} if race else {"poolclass": StaticPool}
    engine = enable_sqlite_foreign_keys(
        create_engine(
            url,
            connect_args={"check_same_thread": False},
            future=True,
            **options,
        )
    )
    Base.metadata.create_all(engine)
    ensure_sqlite_columns(engine)
    with Session(engine) as db:
        seed_draft_versions(db)
        db.commit()
    yield engine
    engine.dispose()


def _setup(client, role):
    owner, org, profile, path = _supplier(client, role)
    package = VALUE if role == "artist" else {**VALUE, "venue": {"hall_id": profile["hall_id"]}}
    tariff_id = _post(
        client,
        f"{path}/tariffs",
        {
            "title": "Тестовый пакет",
            "honorarium_rub": 100000,
            "public_package": package,
        },
        owner,
    )["id"]
    tariff_path = f"{path}/tariffs/{tariff_id}"
    return owner, org, profile, path, tariff_id, tariff_path, package


def _preview(client, tariff_path, user):
    response = client.get(tariff_path + "/package-disclosure", headers=auth_header(user["token"]))
    assert response.status_code == 200, response.text
    assert "no-store" in response.headers["cache-control"]
    return response.json()


def _put(client, tariff_path, user, body):
    return client.put(
        tariff_path + "/package-disclosure", json=body, headers=auth_header(user["token"])
    )


def _approve(client, target, user, preview=None):
    current = preview if preview is not None else _preview(client, target, user)
    return _put(
        client,
        target,
        user,
        {
            "enabled": True,
            "expected_preview_digest": current["preview_digest"],
            "expected_revision": current["revision"],
        },
    )


def _revision_in_db(client, role, tariff_id):
    with client.app.state.SessionLocal() as db:
        return db.get(_model(role), tariff_id).package_disclosure_revision


def _digest_in_db(client, role, tariff_id):
    with client.app.state.SessionLocal() as db:
        return db.get(_model(role), tariff_id).package_disclosure_sha256


@pytest.mark.parametrize("role", ["artist", "venue"])
def test_explicit_owner_disclosure_private_and_optout_no_preview_needed(client, role):
    owner, _, profile, path, tariff_id, target, package = _setup(client, role)
    _publish(client, role, owner, profile)
    before = _preview(client, target, owner)
    assert before["enabled"] is False
    assert before["preview"] == {
        "id": tariff_id,
        "title": "Тестовый пакет",
        "honorarium_rub": 100000,
        "public_package": package,
    }
    digest = before["preview_digest"]
    assert before["revision"] is None
    assert _digest_in_db(client, role, tariff_id) is None
    missing_revision = _put(
        client, target, owner, {"enabled": True, "expected_preview_digest": digest}
    )
    assert missing_revision.status_code == 409 and missing_revision.json() == CONFLICT
    for malformed in (None, "x", digest.upper(), 1, {"unexpected": "no echo"}):
        response = _put(
            client,
            target,
            owner,
            {
                "enabled": True,
                "expected_preview_digest": malformed,
                "expected_revision": before["revision"],
            },
        )
        assert response.status_code == 409 and response.json() == CONFLICT
    assert (
        _put(
            client, target, owner, {"enabled": "true", "expected_preview_digest": digest}
        ).status_code
        == 422
    )
    assert _digest_in_db(client, role, tariff_id) is None
    approved = _approve(client, target, owner, before)
    assert approved.status_code == 200 and approved.json() == {"enabled": True}
    assert _digest_in_db(client, role, tariff_id) == digest
    assert _preview(client, target, owner)["enabled"] is True
    # Every explicit opt-in rotates the private token; replay of an old preview fails.
    approved_revision = _preview(client, target, owner)["revision"]
    assert approved_revision is not None
    assert _approve(client, target, owner, before).status_code == 409
    assert _approve(client, target, owner).status_code == 200
    assert _preview(client, target, owner)["revision"] != approved_revision
    public = _read(client, path).json()["tariffs"][0]
    assert set(public) == {"id", "title", "honorarium_rub"}
    owner_profile = _read(client, path, owner).json()["tariffs"][0]
    assert (
        "preview_digest" not in owner_profile
        and "package_disclosure_sha256" not in owner_profile
        and "revision" not in owner_profile
    )

    disabled = _put(client, target, owner, {"enabled": False, "expected_preview_digest": "stale"})
    assert disabled.status_code == 200 and disabled.json() == {"enabled": False}
    assert _digest_in_db(client, role, tariff_id) is None
    assert _preview(client, target, owner)["enabled"] is False
    assert _put(client, target, owner, {"enabled": False}).status_code == 200
    with client.app.state.SessionLocal() as db:
        audits = (
            db.query(AuditLog).filter_by(entity_id=tariff_id).order_by(AuditLog.created_at).all()
        )
        enabled = [row for row in audits if row.action == "tariff.package_disclosure_enabled"]
        disabled = [row for row in audits if row.action == "tariff.package_disclosure_disabled"]
        assert len(enabled) == 2 and disabled
        assert all(
            row.actor_user_id == owner["user_id"] and row.created_at for row in enabled + disabled
        )
        assert json.loads(enabled[0].payload) == {"sha256": digest}
        assert all(json.loads(row.payload) == {} for row in disabled)


@pytest.mark.parametrize("role", ["artist", "venue"])
def test_scope_real_owner_admin_only_and_foreign_tariff_ids(client, role):
    owner, org, _, _, tariff_id, target, _ = _setup(client, role)
    digest = _preview(client, target, owner)["preview_digest"]
    users = {
        r: register(client, f"disclosure-{role}-{r}@booker.test", r)
        for r in ("viewer", "manager", "admin", "foreign")
    }
    with client.app.state.SessionLocal() as db:
        for member_role in ("viewer", "manager", "admin"):
            db.add(
                TeamMember(
                    organization_id=org["id"],
                    user_id=users[member_role]["user_id"],
                    role=member_role,
                )
            )
        db.commit()
    platform_admin = _promote_admin(
        client, f"disclosure-{role}-platform@booker.test", totp=TEST_TOTP_SECRET
    )
    for user in (users["viewer"], users["manager"], users["foreign"], platform_admin):
        headers = {**auth_header(user["token"]), "X-Booker-Org": org["id"]}
        assert client.get(target + "/package-disclosure", headers=headers).status_code == 403
        for enabled in (True, False):
            assert (
                client.put(
                    target + "/package-disclosure",
                    headers=headers,
                    json={"enabled": enabled, "expected_preview_digest": digest},
                ).status_code
                == 403
            )
    assert client.get(target + "/package-disclosure").status_code == 401
    other, _, _, other_path = _supplier(client, role, "other")
    mismatched = f"{other_path}/tariffs/{tariff_id}/package-disclosure"
    assert client.get(mismatched, headers=auth_header(other["token"])).status_code == 404
    assert (
        client.put(
            mismatched, headers=auth_header(other["token"]), json={"enabled": False}
        ).status_code
        == 404
    )
    assert _digest_in_db(client, role, tariff_id) is None
    assert _preview(client, target, users["admin"])["preview_digest"] == digest
    assert _approve(client, target, users["admin"]).status_code == 200
    assert _put(client, target, users["admin"], {"enabled": False}).status_code == 200


@pytest.mark.parametrize("role", ["artist", "venue"])
def test_edits_invalidate_atomically_and_revert_does_not_reenable(client, role):
    owner, org, _, _, tariff_id, target, package = _setup(client, role)
    manager = register(client, f"disclosure-{role}-editor@booker.test", "Редактор")
    with client.app.state.SessionLocal() as db:
        db.add(TeamMember(organization_id=org["id"], user_id=manager["user_id"], role="manager"))
        db.commit()
    headers = auth_header(manager["token"])
    initial = _preview(client, target, owner)
    digest = initial["preview_digest"]
    assert _approve(client, target, owner, initial).status_code == 200
    current_revision = _preview(client, target, owner)["revision"]
    # Omission and semantic no-op preserve the current consent/revision.
    assert (
        client.patch(
            target, json={"title": "  Тестовый пакет  ", "honorarium_rub": 100000}, headers=headers
        ).status_code
        == 200
    )
    assert (
        client.patch(target, json={"public_package": package}, headers=headers).status_code == 200
    )
    assert _digest_in_db(client, role, tariff_id) == digest
    assert _revision_in_db(client, role, tariff_id) == current_revision

    edits = [
        ({"title": "Другой пакет"}, {"title": "Тестовый пакет"}),
        ({"honorarium_rub": 120000}, {"honorarium_rub": 100000}),
        ({"public_package": {**package, "duration_minutes": 60}}, {"public_package": package}),
    ]
    if role == "artist":
        edits.append(({"hours": 3}, {"hours": 2}))
    for changed, reverted in edits:
        assert _approve(client, target, owner).status_code == 200
        reviewed = _preview(client, target, owner)
        result = client.patch(target, json=changed, headers=headers)
        assert result.status_code == 200, result.text
        assert "package_disclosure_sha256" not in result.json()
        assert _digest_in_db(client, role, tariff_id) is None
        changed_revision = _revision_in_db(client, role, tariff_id)
        assert changed_revision != reviewed["revision"]
        stale = _approve(client, target, owner, reviewed)
        assert stale.status_code == 409 and stale.json() == CONFLICT
        assert client.patch(target, json=reverted, headers=headers).status_code == 200
        reverted_preview = _preview(client, target, owner)
        assert reverted_preview["preview_digest"] == digest
        assert reverted_preview["revision"] != changed_revision
        assert reverted_preview["enabled"] is False
        # Same bytes again are NOT permission to use the old revision (ABA).
        stale = _approve(client, target, owner, reviewed)
        assert stale.status_code == 409 and stale.json() == CONFLICT
        assert _digest_in_db(client, role, tariff_id) is None

    assert _approve(client, target, owner).status_code == 200
    assert client.patch(target, json={"public_package": None}, headers=headers).status_code == 200
    assert _digest_in_db(client, role, tariff_id) is None
    cleared = _preview(client, target, owner)
    assert (
        cleared["enabled"] is False
        and cleared["preview"] is None
        and cleared["preview_digest"] is None
    )


@pytest.mark.parametrize("role", ["artist", "venue"])
def test_invalid_or_empty_and_stale_venue_hall_cannot_opt_in_but_can_opt_out(client, role):
    owner, org, _, _, tariff_id, target, _ = _setup(client, role)
    previously_valid_preview = _preview(client, target, owner)
    invalid = ["not JSON", '{"version":2}', '{"version":1}', '{"version":1,"items":[]}']
    if role == "venue":
        other_venue = _post(
            client, "/venues", {"organization_id": org["id"], "name": "Другой зал"}, owner
        )
        invalid += [
            json.dumps({"version": 1, "venue": {"hall_id": other_venue["hall_id"]}}),
            '{"version":1,"venue":{"hall_id":"missing"}}',
        ]
    for raw in invalid:
        with client.app.state.SessionLocal() as db:
            row = db.get(_model(role), tariff_id)
            row.public_package_json = raw
            row.package_disclosure_sha256 = "invalid stored marker"
            db.commit()
        invalid_preview = _preview(client, target, owner)
        assert (
            invalid_preview["enabled"] is False
            and invalid_preview["preview"] is None
            and invalid_preview["preview_digest"] is None
        )
        response = _approve(client, target, owner, previously_valid_preview)
        assert response.status_code == 409 and response.json() == CONFLICT
        assert _digest_in_db(client, role, tariff_id) == "invalid stored marker"
        assert _put(client, target, owner, {"enabled": False}).status_code == 200
        with client.app.state.SessionLocal() as db:
            row = db.get(_model(role), tariff_id)
            assert row.public_package_json == raw and row.package_disclosure_sha256 is None
            audits = db.query(AuditLog).filter_by(entity_id=tariff_id).all()
            assert all(
                "invalid stored marker" not in item.payload and raw not in item.payload
                for item in audits
            )


def _verify_cas_interleave(client, monkeypatch, competing):
    owner, org, _, _, tariff_id, target, _ = _setup(client, "artist")
    review = _preview(client, target, owner)
    assert review["revision"] is None
    original = catalog._tariff_disclosure_preview

    def interleave(*args, **kwargs):
        result = original(*args, **kwargs)
        # A real separate connection commits between read and conditional UPDATE.
        with client.app.state.SessionLocal() as other:
            row = other.get(_model("artist"), tariff_id)
            if competing == "role_revoked":
                member = (
                    other.query(TeamMember)
                    .filter_by(
                        organization_id=org["id"],
                        user_id=owner["user_id"],
                    )
                    .one()
                )
                member.role = "viewer"
            else:
                if competing == "edit":
                    row.title = "Конкурирующее изменение"
                row.package_disclosure_sha256 = None
                row.package_disclosure_revision = str(uuid4())
            other.commit()
        return result

    monkeypatch.setattr(catalog, "_tariff_disclosure_preview", interleave)
    response = _approve(client, target, owner, review)
    assert response.status_code == 409 and response.json() == CONFLICT
    assert _digest_in_db(client, "artist", tariff_id) is None
    with client.app.state.SessionLocal() as db:
        row = db.get(_model("artist"), tariff_id)
        if competing == "edit":
            assert row.title == "Конкурирующее изменение"
        assert (
            not db.query(AuditLog)
            .filter_by(
                entity_id=tariff_id,
                action="tariff.package_disclosure_enabled",
            )
            .count()
        )


@pytest.mark.parametrize("competing", ["edit", "optout", "role_revoked"])
def test_cas_rejects_real_second_connection_change_between_preview_and_update(
    client, monkeypatch, competing
):
    _verify_cas_interleave(client, monkeypatch, competing)


@pytest.mark.postgres_integration
def test_postgres_cas_rejects_same_null_optout_between_preview_and_update(client, monkeypatch):
    _verify_cas_interleave(client, monkeypatch, "optout")


def test_meaningful_patch_forces_disclosure_null_even_when_initially_loaded_null(
    client, monkeypatch
):
    owner, _, profile, _, tariff_id, target, _ = _setup(client, "artist")
    digest = _preview(client, target, owner)["preview_digest"]
    original = catalog._invalidate_changed_package_disclosure

    def interleave(*args, **kwargs):
        # Main request has assigned new title but has not flushed; other commit
        # installs the exact old reviewed digest while its ORM still saw NULL.
        with client.app.state.SessionLocal() as other:
            row = other.get(_model("artist"), tariff_id)
            assert row.package_disclosure_sha256 is None
            assert (
                tariff_package_disclosure_digest(
                    row.public_package_json,
                    role="artist",
                    profile_id=profile["id"],
                    tariff_id=tariff_id,
                    title=row.title,
                    honorarium_rub=row.honorarium_rub,
                    artist_hours=row.hours,
                )
                == digest
            )
            row.package_disclosure_sha256 = digest
            row.package_disclosure_revision = str(uuid4())
            other.commit()
        return original(*args, **kwargs)

    monkeypatch.setattr(catalog, "_invalidate_changed_package_disclosure", interleave)
    response = client.patch(target, json={"title": "Новое"}, headers=auth_header(owner["token"]))
    assert response.status_code == 200, response.text
    assert _digest_in_db(client, "artist", tariff_id) is None


def test_disclosure_does_not_change_existing_offer_contract_or_payment(client):
    ctx, contract = _issue(client)
    owner, customer = ctx["owner"], ctx["customer"]
    path = f"/artists/{ctx['artist']['id']}"
    tariff_id = _read(client, path, owner).json()["tariffs"][0]["id"]
    target = f"{path}/tariffs/{tariff_id}"
    room = f"/deal-room/{ctx['booking_id']}"
    before = _read(client, room, customer).json()
    assert before["contract"]["body_sha256"] == contract["body_sha256"]
    assert (
        client.patch(
            target, json={"public_package": VALUE}, headers=auth_header(owner["token"])
        ).status_code
        == 200
    )
    assert _approve(client, target, owner).status_code == 200
    assert _put(client, target, owner, {"enabled": False}).status_code == 200
    after = _read(client, room, customer).json()
    for key in ("quote", "offer_versions", "contract", "status", "payment", "payment_obligations"):
        assert after[key] == before[key]
    assert after["payment"] is None
    with client.app.state.SessionLocal() as db:
        assert db.query(Payment).filter_by(booking_id=ctx["booking_id"]).count() == 0


@pytest.mark.parametrize("role", ["artist", "venue"])
def test_same_null_optout_invalidates_old_preview_without_any_package_edit(client, role):
    owner, _, _, _, tariff_id, target, _ = _setup(client, role)
    before = _preview(client, target, owner)
    assert before["revision"] is None and before["enabled"] is False
    assert _put(client, target, owner, {"enabled": False}).status_code == 200
    after = _preview(client, target, owner)
    assert after["revision"] is not None and after["preview_digest"] == before["preview_digest"]
    stale = _approve(client, target, owner, before)
    assert stale.status_code == 409 and stale.json() == CONFLICT
    assert _digest_in_db(client, role, tariff_id) is None
    assert _approve(client, target, owner, after).status_code == 200


@pytest.mark.parametrize("role", ["artist", "venue"])
def test_missing_or_corrupt_stored_revision_never_counts_as_consent(client, role):
    owner, _, _, _, tariff_id, target, _ = _setup(client, role)
    before = _preview(client, target, owner)
    with client.app.state.SessionLocal() as db:
        row = db.get(_model(role), tariff_id)
        row.package_disclosure_sha256 = before["preview_digest"]
        db.commit()
    assert _preview(client, target, owner)["enabled"] is False
    with client.app.state.SessionLocal() as db:
        db.get(_model(role), tariff_id).package_disclosure_revision = "corrupt revision"
        db.commit()
    unknown = _preview(client, target, owner)
    assert unknown == {"enabled": False, "preview": None, "preview_digest": None, "revision": None}
    assert _approve(client, target, owner, before).status_code == 409
    assert _put(client, target, owner, {"enabled": False}).status_code == 200
    repaired = _preview(client, target, owner)
    assert repaired["enabled"] is False and repaired["revision"] is not None
    assert repaired["preview_digest"] == before["preview_digest"]
    assert _approve(client, target, owner, repaired).status_code == 200
