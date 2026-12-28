from datetime import timedelta

import pytest
from sqlalchemy import event

from booker_api.config import settings
from booker_api.models import ArtistTariff, SessionToken, TeamMember, User
from tests.conftest import auth_header, register
from tests.test_compatibility_evidence import candidate  # noqa: F401

PATH = "/event-build/preview"


@pytest.fixture
def access(client, monkeypatch):
    from booker_api import event_build_http_guard
    from booker_api.routers import event_build

    monkeypatch.setattr(settings, "event_build_preview_enabled", True)
    monkeypatch.setattr(settings, "runtime_env", "test")
    monkeypatch.setattr(settings, "rate_limit_backend", "memory")
    event_build_http_guard.preview_global_limiter.reset()
    event_build.preview_user_limiter.reset()
    user = register(client, "preview-customer@booker.test")
    auth = auth_header(user["token"])
    org = client.post("/orgs", json={"name": "Preview", "kind": "customer"}, headers=auth).json()
    headers = {**auth, "X-Booker-Org": org["id"]}
    return user, org, headers


def payload(ctx):
    return {
        "city": "Москва", "starts_at": ctx.starts_at.isoformat(),
        "ends_at": ctx.ends_at.isoformat(), "guest_count": 100, "budget_rub": 500_000,
        "roles": [
            {"slot": "music", "resource_type": "artist", "category": "dj", "required": True,
             "pin": {"resource_id": ctx.artist_ids[0]}},
            {"slot": "space", "resource_type": "venue", "required": True,
             "pin": {"resource_id": ctx.venue_id, "hall_id": ctx.hall_id}},
        ],
        "requires_assembly": True, "requires_equipment": True,
        "equipment_requirements": [{"code": "sound", "quantity": 1}],
    }


def private(response):
    assert response.headers["cache-control"] == "private, no-store"
    assert "authorization" in response.headers["vary"].lower()
    assert "x-booker-org" in response.headers["vary"].lower()


def test_default_off_before_parsing_or_auth(client):
    assert not settings.event_build_preview_enabled
    assert PATH not in client.get("/openapi.json").json()["paths"]
    response = client.post(PATH, content=b"not json")
    assert response.status_code == 404
    private(response)


def test_user_scope_and_real_public_preview_no_dml(
    client, SessionLocal, candidate, access,  # noqa: F811
):
    ctx, _, _ = candidate
    _, _org, headers = access
    with SessionLocal() as db:
        db.add(ArtistTariff(artist_id=ctx.artist_ids[0], title="exact", hours=3,
                           honorarium_rub=123_000))
        db.commit()
        # Force session heartbeat stale: preview must still be a read.
        user = db.query(User).filter(User.email == "preview-customer@booker.test").one()
        token = db.query(SessionToken).filter(SessionToken.user_id == user.id).one()
        token.last_seen_at = ctx.now - timedelta(days=1)
        db.commit()
        statements = []

        def observed(conn, cursor, statement, params, context, executemany):
            statements.append(statement.strip().split()[0].upper())

        event.listen(db.bind, "before_cursor_execute", observed)
        try:
            response = client.post(PATH, json=payload(ctx), headers=headers)
        finally:
            event.remove(db.bind, "before_cursor_execute", observed)
        assert set(statements) <= {"SELECT", "WITH"}
    assert response.status_code == 200, response.text
    private(response)
    body = response.json()
    assert body["variants"]
    variant = body["variants"][0]
    assert variant["known_floor_rub"] == 123_000
    assert variant["unknown_cost_count"] == 1
    assert variant["compatibility"] == "unknown"
    assert {item["resource_id"] for item in variant["items"]} == {ctx.venue_id, ctx.artist_ids[0]}
    assert variant["items"][1]["hall_id"] == ctx.hall_id
    assert "published_windows" not in response.text and "organization_id" not in response.text


def test_access_denies_missing_wrong_org_viewer_admin_without_membership(
    client, SessionLocal, candidate, access,  # noqa: F811
):
    ctx, _, _ = candidate
    user, org, headers = access
    body = payload(ctx)
    assert client.post(PATH, json=body).status_code == 401
    assert client.post(PATH, json=body, headers=auth_header(user["token"])).status_code == 409
    wrong = {**headers, "X-Booker-Org": "other"}
    assert client.post(PATH, json=body, headers=wrong).status_code == 409
    with SessionLocal() as db:
        account = db.query(User).filter(User.email == "preview-customer@booker.test").one()
        member = db.query(TeamMember).filter(
            TeamMember.user_id == account.id, TeamMember.organization_id == org["id"],
        ).one()
        member.role = "viewer"
        db.commit()
    assert client.post(PATH, json=body, headers=headers).status_code == 403
    with SessionLocal() as db:
        account = db.query(User).filter(User.email == "preview-customer@booker.test").one()
        account.email_verified_at = ctx.now
        account.is_platform_admin = True
        member = db.query(TeamMember).filter(
            TeamMember.user_id == account.id, TeamMember.organization_id == org["id"],
        ).one()
        db.delete(member)
        db.commit()
    assert client.post(PATH, json=body, headers=headers).status_code == 403


@pytest.mark.parametrize("change", ["price", "category", "hall", "naive", "guest", "extra", "equipment"])
def test_strict_input(client, candidate, access, change):  # noqa: F811
    ctx, _, _ = candidate
    _, _, headers = access
    body = payload(ctx)
    if change == "price":
        body["roles"][0]["from_rub"] = 1
    elif change == "category":
        body["roles"][0]["category"] = "arbitrary"
    elif change == "hall":
        body["roles"][1]["pin"].pop("hall_id")
    elif change == "naive":
        body["starts_at"] = ctx.starts_at.replace(tzinfo=None).isoformat()
    elif change == "guest":
        body["guest_count"] = True
    elif change == "extra":
        body["candidate"] = {}
    elif change == "equipment":
        body["requires_equipment"] = False
    response = client.post(PATH, json=body, headers=headers)
    assert response.status_code == 422, response.text
    private(response)


def test_query_and_body_limit(client, candidate, access):  # noqa: F811
    ctx, _, _ = candidate
    _, _, headers = access
    response = client.post(PATH+"?anything=yes", json=payload(ctx), headers=headers)
    assert response.status_code == 400
    private(response)
    response = client.post(PATH, content=b"x"*8193, headers=headers)
    assert response.status_code == 413
    private(response)


def test_flag_cannot_be_enabled_in_deployed_or_database_limited_environment():
    from booker_api.config import Settings, event_build_preview_allowed, validate_runtime_config

    for runtime, backend in (("production", "auto"), ("staging", "auto"), ("local", "database")):
        config = Settings(runtime_env=runtime, rate_limit_backend=backend,
                          event_build_preview_enabled=True)
        assert not event_build_preview_allowed(config)
        with pytest.raises(RuntimeError, match="BOOKER_EVENT_BUILD_PREVIEW_ENABLED"):
            validate_runtime_config(config)


def test_private_revoke_and_absent_pin_uniform(client, candidate, access, SessionLocal):  # noqa: F811
    from booker_api.models import Venue

    ctx, _, _ = candidate
    _, _, headers = access
    with SessionLocal() as db:
        db.get(Venue, ctx.venue_id).publication_enabled = False
        db.commit()
    body = payload(ctx)
    revoked = client.post(PATH, json=body, headers=headers)
    body["roles"][1]["pin"]["resource_id"] = "missing"
    absent = client.post(PATH, json=body, headers=headers)
    assert revoked.status_code == absent.status_code == 200
    assert revoked.json() == absent.json()
    assert revoked.json()["variants"] == [] and revoked.json()["status"] == "insufficient_data"
    private(revoked)
    private(absent)


def test_overflow_budget_and_concurrency_fail_closed(client, candidate, access, monkeypatch):  # noqa: F811
    from booker_api.event_build_candidates import EnumerationLimitExceeded
    from booker_api.routers import event_build

    ctx, _, _ = candidate
    _, _, headers = access
    assert event_build._preview_slot.acquire(blocking=False)
    try:
        busy = client.post(PATH, json=payload(ctx), headers=headers)
        assert busy.status_code == 429
        private(busy)
    finally:
        event_build._preview_slot.release()

    with monkeypatch.context() as patch:
        def overflow(*args):
            raise EnumerationLimitExceeded("hidden candidate count")

        patch.setattr(event_build, "evaluate_public_candidates", overflow)
        response = client.post(PATH, json=payload(ctx), headers=headers)
        assert response.status_code == 200 and response.json()["status"] == "incomplete"
        assert not response.json()["variants"] and "hidden" not in response.text

    with monkeypatch.context() as patch:
        patch.setattr(event_build, "MAX_SQL_STATEMENTS", 6)
        response = client.post(PATH, json=payload(ctx), headers=headers)
        assert response.status_code == 200 and response.json()["status"] == "incomplete"
        assert not response.json()["variants"]
        private(response)


def test_user_limit_and_membership_writer_roles(client, candidate, access, SessionLocal):  # noqa: F811
    ctx, _, _ = candidate
    _, org, headers = access
    for role in ("manager", "admin"):
        with SessionLocal() as db:
            member = db.query(TeamMember).filter(TeamMember.organization_id == org["id"]).one()
            member.role = role
            db.commit()
        assert client.post(PATH, json=payload(ctx), headers=headers).status_code == 200
    for _ in range(3):
        assert client.post(PATH, json=payload(ctx), headers=headers).status_code == 200
    limit = client.post(PATH, json=payload(ctx), headers=headers)
    assert limit.status_code == 429 and "retry-after" in limit.headers
    private(limit)


def test_expired_session_read_does_not_delete(client, candidate, access, SessionLocal):  # noqa: F811
    ctx, _, _ = candidate
    _, _, headers = access
    with SessionLocal() as db:
        user = db.query(User).filter(User.email == "preview-customer@booker.test").one()
        token = db.query(SessionToken).filter(SessionToken.user_id == user.id).one()
        key = token.token
        token.expires_at = ctx.now - timedelta(days=1)
        db.commit()
    result = client.post(PATH, json=payload(ctx), headers=headers)
    assert result.status_code == 401
    private(result)
    with SessionLocal() as db:
        assert db.get(SessionToken, key) is not None


def test_repeated_json_keys_and_header_fail_before_model(client, access):
    _, _, headers = access
    response = client.post(PATH, content=b'{"city":"Moscow","city":"other"}',
                           headers={**headers, "Content-Type": "application/json"})
    assert response.status_code == 422
    private(response)
    response = client.post(PATH, json={}, headers=[*headers.items(), ("X-Booker-Org", "other")])
    assert response.status_code == 400
    private(response)


def test_read_budget_rejects_text_cte_write_and_restores_connection(
    client, candidate, access, SessionLocal, monkeypatch,  # noqa: F811
):
    from sqlalchemy import text

    from booker_api.routers import event_build

    ctx, _, _ = candidate
    _, org, headers = access

    def unexpected_write(db, *args):
        db.execute(text("WITH src AS (SELECT 1) UPDATE organizations SET name='wrong'"))

    monkeypatch.setattr(event_build, "discover_public_pools", unexpected_write)
    response = client.post(PATH, json=payload(ctx), headers=headers)
    assert response.status_code == 200 and response.json()["status"] == "incomplete"
    private(response)
    with SessionLocal() as db:
        from booker_api.models import Organization

        row = db.get(Organization, org["id"])
        assert row.name == "Preview"
        row.name = "still writable"
        db.commit()


def test_supplier_active_workspace_and_duplicate_role_denied(client, candidate, access):  # noqa: F811
    ctx, _, _ = candidate
    user, _, headers = access
    body = payload(ctx)
    body["roles"].append(body["roles"][0])
    assert client.post(PATH, json=body, headers=headers).status_code == 422
    auth = auth_header(user["token"])
    supplier = client.post("/orgs", json={"name": "Artist", "kind": "artist"}, headers=auth).json()
    supplier_headers = {**auth, "X-Booker-Org": supplier["id"]}
    result = client.post(PATH, json=payload(ctx), headers=supplier_headers)
    assert result.status_code == 403
    private(result)


def test_error_does_not_echo_arbitrary_values(client, candidate, access):  # noqa: F811
    ctx, _, _ = candidate
    _, _, headers = access
    body = payload(ctx)
    body["unsupported"] = "PRIVATE-UNSUPPORTED-MARKER"
    response = client.post(PATH, json=body, headers=headers)
    assert response.status_code == 422
    assert "PRIVATE-UNSUPPORTED-MARKER" not in response.text
    private(response)


@pytest.mark.parametrize("far_future", [False, True])
def test_preview_duration_and_horizon_capped(client, candidate, access, far_future):  # noqa: F811
    ctx, _, _ = candidate
    _, _, headers = access
    body = payload(ctx)
    if far_future:
        body["starts_at"] = (ctx.now + timedelta(days=367)).isoformat()
        body["ends_at"] = (ctx.now + timedelta(days=367, hours=2)).isoformat()
    else:
        body["ends_at"] = (ctx.starts_at + timedelta(hours=25)).isoformat()
    response = client.post(PATH, json=body, headers=headers)
    assert response.status_code == 422
    private(response)


def test_preparse_admission_rejects_without_body_parse(client, access):
    from booker_api import event_build_http_guard

    _, _, headers = access
    assert event_build_http_guard._preview_admission.acquire(blocking=False)
    try:
        # Even malformed JSON/body never reaches parsing when the path is busy.
        result = client.post(PATH, content=b"not json", headers=headers)
        assert result.status_code == 429
        private(result)
    finally:
        event_build_http_guard._preview_admission.release()
    result = client.post(PATH, content=b"not json", headers=headers)
    assert result.status_code == 422
    private(result)
    assert event_build_http_guard._preview_admission.acquire(blocking=False)
    event_build_http_guard._preview_admission.release()


def test_sqlite_lock_wait_bounded_and_connection_settings_restored(tmp_path, monkeypatch):
    import sqlite3
    import time

    from sqlalchemy import create_engine, select
    from sqlalchemy.orm import Session

    from booker_api.routers import event_build

    path = tmp_path / "lock-test.db"
    with sqlite3.connect(path) as writer:
        writer.execute("CREATE TABLE probe (id INTEGER PRIMARY KEY)")
        writer.execute("INSERT INTO probe VALUES (1)")
    engine = create_engine(f"sqlite:///{path}", connect_args={"timeout": 1})
    monkeypatch.setattr(event_build, "SQL_DEADLINE_SECONDS", 0.12)
    writer = sqlite3.connect(path)
    try:
        writer.execute("BEGIN EXCLUSIVE")
        with Session(engine) as db:
            raw = db.connection().connection.driver_connection
            old_busy = raw.execute("PRAGMA busy_timeout").fetchone()[0]
            start = time.monotonic()
            with pytest.raises(Exception, match="locked|budget exceeded"), event_build._read_budget(db):
                db.execute(select(User.id)).all()
            waited = time.monotonic() - start
            assert waited < 0.60, waited
            assert raw.execute("PRAGMA busy_timeout").fetchone()[0] == old_busy
            assert raw.execute("PRAGMA query_only").fetchone()[0] == 0
    finally:
        writer.rollback()
        writer.close()
        engine.dispose()


def test_read_budget_setup_failure_restores_owned_connection(tmp_path, monkeypatch):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session

    from booker_api.routers import event_build

    engine = create_engine(f"sqlite:///{tmp_path / 'setup-fail.db'}")
    try:
        with Session(engine) as db:
            raw = db.connection().connection.driver_connection
            raw.execute("PRAGMA busy_timeout=777")
            raw.execute("PRAGMA query_only=OFF")

            def fail(*args, **kwargs):
                raise RuntimeError("injected listener failure")

            monkeypatch.setattr(event_build.event, "listen", fail)
            with pytest.raises(RuntimeError, match="Unsafe read budget setup"), event_build._read_budget(db):
                pytest.fail("No preview after setup failure")
            assert raw.execute("PRAGMA query_only").fetchone()[0] == 0
            assert raw.execute("PRAGMA busy_timeout").fetchone()[0] == 777
    finally:
        engine.dispose()


@pytest.mark.parametrize("revoked", ["member", "workspace", "venue"])
def test_separate_transaction_revoke_after_evaluation_has_no_ids(
    client, candidate, access, SessionLocal, tmp_path, monkeypatch, revoked,  # noqa: F811
):
    import sqlite3

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from booker_api.db import get_db
    from booker_api.models import Venue
    from booker_api.routers import event_build

    ctx, _, _ = candidate
    _, org, headers = access
    path = tmp_path / "race.db"
    # Exact authorized synthetic fixture copied into a file DB, permitting an
    # actual independent writer while preview owns its read-only connection.
    with SessionLocal() as source, sqlite3.connect(path) as target:
        source.connection().connection.driver_connection.backup(target)
    engine = create_engine(f"sqlite:///{path}")
    with engine.begin() as conn:
        conn.exec_driver_sql("PRAGMA journal_mode=WAL")
    scratch = sessionmaker(bind=engine, autoflush=False, future=True)

    def override():
        with scratch() as db:
            yield db

    actual = event_build.evaluate_public_candidates

    def change_after_evaluation(db, *args):
        result = actual(db, *args)
        assert result.candidates
        with scratch() as writer:
            if revoked == "venue":
                writer.get(Venue, ctx.venue_id).publication_enabled = False
            else:
                user = writer.query(User).filter(User.email == "preview-customer@booker.test").one()
                if revoked == "workspace":
                    user.active_organization_id = None
                else:
                    writer.query(TeamMember).filter(
                        TeamMember.user_id == user.id, TeamMember.organization_id == org["id"],
                    ).one().role = "viewer"
            writer.commit()
        return result

    monkeypatch.setattr(event_build, "evaluate_public_candidates", change_after_evaluation)
    old = client.app.dependency_overrides[get_db]
    client.app.dependency_overrides[get_db] = override
    try:
        response = client.post(PATH, json=payload(ctx), headers=headers)
    finally:
        client.app.dependency_overrides[get_db] = old
        engine.dispose()
    assert response.status_code == {"member": 403, "workspace": 409, "venue": 200}[revoked]
    assert ctx.venue_id not in response.text and ctx.artist_ids[0] not in response.text
    if revoked == "venue":
        assert response.json()["variants"] == [] and response.json()["status"] == "incomplete"
    private(response)


def test_admission_released_on_disconnect_timeout_and_downstream_error(monkeypatch):
    import anyio

    from booker_api import event_build_http_guard as guard

    monkeypatch.setattr(settings, "event_build_preview_enabled", True)
    monkeypatch.setattr(settings, "runtime_env", "test")
    monkeypatch.setattr(settings, "rate_limit_backend", "memory")
    monkeypatch.setattr(guard, "BODY_RECEIVE_SECONDS", 0.02)
    guard.preview_global_limiter.reset()
    scope = {"type": "http", "path": PATH, "method": "POST", "headers": []}
    sent = []

    async def broken(*args):
        raise RuntimeError("downstream failure")

    async def send(message):
        sent.append(message)

    async def disconnect():
        return {"type": "http.disconnect"}

    async def slow():
        await anyio.sleep(0.2)
        return {"type": "http.request", "body": b"{}", "more_body": False}

    async def good():
        return {"type": "http.request", "body": b"{}", "more_body": False}

    middleware = guard.EventBuildPreviewMiddleware(broken)
    anyio.run(middleware, scope, disconnect, send)
    assert not sent
    assert guard._preview_admission.acquire(blocking=False)
    guard._preview_admission.release()
    anyio.run(middleware, scope, slow, send)
    assert sent[0]["status"] == 408
    assert guard._preview_admission.acquire(blocking=False)
    guard._preview_admission.release()
    with pytest.raises(RuntimeError, match="downstream failure"):
        anyio.run(middleware, scope, good, send)
    assert guard._preview_admission.acquire(blocking=False)
    guard._preview_admission.release()
