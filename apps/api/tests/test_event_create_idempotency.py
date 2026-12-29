from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import sessionmaker

from alembic import command
from booker_api.db import Base, ensure_sqlite_columns
from booker_api.models import AuditLog, Event, EventTeamRequirement, Organization, TeamMember, User
from booker_api.routers.deals import create_event
from tests.conftest import auth_header, register
from tests.test_alembic import _alembic_config

BODY = {
    "title": "Каталог",
    "event_date": "2027-01-03T11:00:00Z",
    "requirements": [{"category_code": "dj", "qty": 2}],
}
KEY = "studio-event-key-01"


def test_replay_is_authorized_and_read_only(client, SessionLocal):
    owner = register(client, "create@booker.test")
    auth = auth_header(owner["token"])
    headers = {**auth, "Idempotency-Key": KEY}
    org = client.post("/orgs", json={"name": "Demo", "kind": "customer"}, headers=auth).json()
    body = dict(BODY, organization_id=org["id"])

    def post(data=body, h=headers):
        return client.post("/events", json=data, headers=h)

    first = post().json()
    assert first["replayed"] is False and len(first["requirements"]) == 1
    same = post(
        dict(body, guest_count=50, city="Москва", notes="", event_date="2027-01-03T11:00:00+00:00")
    )
    assert same.json() == dict(first, replayed=True)
    defaults = dict(first["requirements"][0], id="ignored", category_code=" DJ ")
    assert post(dict(body, requirements=[defaults])).json() == same.json()
    with SessionLocal() as db:
        row = db.get(Event, first["id"])
        assert KEY not in vars(row).values()
        row.title = "Edited"
        row.notes = "DJ: 3"
        db.query(EventTeamRequirement).delete()
        db.commit()
        audits = db.query(AuditLog).count()
    assert post().json() == dict(first, requirements=[], replayed=True)
    for change in ({"title": "Other"}, {"requirements": []}, {"notes": "changed"}):
        assert post(dict(body, **change)).status_code == 409
    with SessionLocal() as db:
        assert db.query(Event).one().title == "Edited"
        assert db.query(EventTeamRequirement).count() == 0
        assert db.query(AuditLog).count() == audits
    for key in ("short", "x" * 129):
        assert post(h={**auth, "Idempotency-Key": key}).status_code == 422
    assert post(h={**auth, "Idempotency-Key": KEY + "2"}).json()["replayed"] is False
    legacy = post(h=auth).json()
    assert set(legacy) == {"id", "status", "requirements"}
    assert legacy["id"] != post(h=auth).json()["id"]
    with SessionLocal() as db:
        owner_id = db.query(TeamMember).filter_by(organization_id=org["id"]).one().user_id
        second = Organization(name="Second", kind="customer")
        db.add(second)
        db.flush()
        db.add(TeamMember(user_id=owner_id, organization_id=second.id, role="owner"))
        second_id = second.id
        db.commit()
    assert post(dict(body, organization_id=second_id)).json()["id"] != first["id"]
    other = register(client, "other-create@booker.test")
    other_headers = {**auth_header(other["token"]), "Idempotency-Key": KEY}
    assert post(h=other_headers).status_code == 403
    with SessionLocal() as db:
        db.add(
            TeamMember(
                user_id=db.query(User).filter_by(email="other-create@booker.test").one().id,
                organization_id=org["id"],
                role="manager",
            )
        )
        db.commit()
    assert post(h=other_headers).json()["id"] != first["id"]
    with SessionLocal() as db:
        db.query(TeamMember).filter_by(
            organization_id=org["id"], role="manager"
        ).one().role = "viewer"
        db.commit()
    assert post(h=other_headers).status_code == 403


def test_unrelated_integrity_error_propagates(client):
    from sqlalchemy.exc import IntegrityError

    auth = auth_header(register(client, "collision@booker.test")["token"])
    org = client.post("/orgs", json={"name": "Demo", "kind": "customer"}, headers=auth).json()

    def fail(_mapper, _connection, _target):
        raise IntegrityError("insert", (), ValueError("UNIQUE constraint failed: events.id"))

    event.listen(Event, "before_insert", fail)
    try:
        with pytest.raises(IntegrityError, match="events.id"):
            client.post(
                "/events",
                json=dict(BODY, organization_id=org["id"]),
                headers={**auth, "Idempotency-Key": KEY},
            )
    finally:
        event.remove(Event, "before_insert", fail)


def _race(engine):
    sessions = sessionmaker(bind=engine, autoflush=False)
    with sessions.begin() as db:
        db.add(User(id="race-user", email="race@booker.test", full_name="Race", password_hash="x"))
        db.add(Organization(id="race-org", name="Race", kind="customer"))
        db.flush()
        db.add(TeamMember(user_id="race-user", organization_id="race-org", role="owner"))
    ready = Barrier(2, timeout=10)

    def sync_insert(_mapper, _connection, _target):
        ready.wait()

    def create(_):
        with sessions() as db:
            return create_event(
                dict(BODY, organization_id="race-org"), db.get(User, "race-user"), db, KEY
            )

    event.listen(Event, "before_insert", sync_insert)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(create, range(2)))
    finally:
        event.remove(Event, "before_insert", sync_insert)
    assert sorted(row["replayed"] for row in results) == [False, True]
    assert results[0]["id"] == results[1]["id"]
    with sessions() as db:
        assert db.query(Event).count() == db.query(EventTeamRequirement).count() == 1
        assert db.query(AuditLog).filter_by(action="requirement.created").count() == 1


def test_sqlite_race(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'race.sqlite'}")
    Base.metadata.create_all(engine)
    _race(engine)


@pytest.mark.postgres_integration
def test_postgres_event_create_race():
    import os

    from tests.postgres_harness import isolated_postgres_schema

    if not os.getenv("TEST_POSTGRES_DSN"):
        pytest.skip("Dedicated PostgreSQL fixture required")
    with isolated_postgres_schema(os.environ["TEST_POSTGRES_DSN"]) as (engine, config, _):
        command.upgrade(config, "head")
        _race(engine)


@pytest.mark.parametrize("startup", [False, True])
def test_upgrade_legacy_events(tmp_path, startup):
    url = f"sqlite:///{tmp_path / 'old.sqlite'}"
    config = _alembic_config(url)
    command.upgrade(config, "c13a45b67c89")
    engine = create_engine(url)
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO organizations (id,name,kind,city,created_at) VALUES ('org','Test','customer','Москва',CURRENT_TIMESTAMP)"
            )
        )
        conn.execute(
            text(
                "INSERT INTO events (id,organization_id,title,city,event_date,guest_count,notes,status) VALUES ('old','org','Test','Москва',CURRENT_TIMESTAMP,50,'legacy','Draft')"
            )
        )
    if not startup:
        command.upgrade(config, "head")
    ensure_sqlite_columns(engine)
    ensure_sqlite_columns(engine)
    with engine.connect() as conn:
        assert (
            conn.execute(
                text(
                    "SELECT COUNT(*) FROM pragma_index_list('events') WHERE name='uq_events_org_create_key' AND [unique]=1"
                )
            ).scalar_one()
            == 1
        )
        assert conn.execute(
            text("SELECT notes,create_key_hash,create_fingerprint FROM events")
        ).one() == ("legacy", None, None)
