from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine

from booker_api.event_create_schema import verify_event_create_schema


@pytest.mark.parametrize(
    ("key_type", "fingerprint", "index_ddl", "valid"),
    [
        ("VARCHAR(64)", "VARCHAR(64)", ("UNIQUE INDEX uq_events_org_create_key "
         "ON events(organization_id,create_key_hash)"), True),
        ("VARCHAR(63)", "VARCHAR(64)", ("UNIQUE INDEX uq_events_org_create_key "
         "ON events(organization_id,create_key_hash)"), False),
        ("VARCHAR(64) NOT NULL", "VARCHAR(64)", ("UNIQUE INDEX uq_events_org_create_key "
         "ON events(organization_id,create_key_hash)"), False),
        ("VARCHAR(64)", "TEXT", ("UNIQUE INDEX uq_events_org_create_key "
         "ON events(organization_id,create_key_hash)"), False),
        ("VARCHAR(64)", "VARCHAR(64)", ("INDEX uq_events_org_create_key "
         "ON events(organization_id,create_key_hash)"), False),
        ("VARCHAR(64)", "VARCHAR(64)", ("UNIQUE INDEX uq_events_org_create_key "
         "ON events(create_key_hash,organization_id)"), False),
        ("VARCHAR(64)", "VARCHAR(64)", ("UNIQUE INDEX uq_events_org_create_key "
         "ON events(organization_id,create_key_hash) WHERE create_key_hash IS NOT NULL"), False),
        ("VARCHAR(64)", "VARCHAR(64)", ("UNIQUE INDEX uq_events_org_create_key "
         "ON events(organization_id,lower(create_key_hash))"), False),
        ("VARCHAR(64)", "VARCHAR(64)", None, False),
    ],
)
def test_actual_sqlite_metadata(key_type, fingerprint, index_ddl, valid):
    engine = create_engine("sqlite://")
    with engine.begin() as conn:
        conn.exec_driver_sql(
            f"CREATE TABLE events (organization_id VARCHAR(36), "
            f"create_key_hash {key_type}, create_fingerprint {fingerprint})"
        )
        if index_ddl:
            conn.exec_driver_sql(f"CREATE {index_ddl}")
        if valid:
            verify_event_create_schema(conn)
            # Legacy clients may still create multiple events without a key.
            conn.exec_driver_sql("INSERT INTO events (organization_id) VALUES ('a'), ('a')")
        else:
            with pytest.raises(RuntimeError, match="Event create schema"):
                verify_event_create_schema(conn)


class FakePG:
    dialect = SimpleNamespace(name="postgresql")

    def __init__(self, index, columns=None):
        self.index = index
        self.columns = columns if columns is not None else [
            {"name": "create_key_hash", "type": "character varying(64)", "nullable": True},
            {"name": "create_fingerprint", "type": "character varying(64)", "nullable": True},
        ]
        self.queries = []

    def execute(self, statement):
        sql = str(statement)
        self.queries.append(sql)
        assert "to_regclass('events')" in sql
        assert "SELECT" in sql and "pg_catalog." in sql
        rows = self.index if "pg_catalog.pg_index" in sql else self.columns
        return SimpleNamespace(mappings=lambda: SimpleNamespace(all=lambda: rows))


PG_INDEX = {"unique": True, "valid": True, "ready": True, "live": True, "immediate": True,
                "nulls_not_distinct": False, "full": True, "plain": True,
                "keys": ["organization_id", "create_key_hash"], "key_count": 2, "total_count": 2}


@pytest.mark.parametrize(("change", "valid"), [
    ({}, True), ({"unique": False}, False), ({"valid": False}, False),
    ({"ready": False}, False), ({"live": False}, False),
    ({"immediate": False}, False), ({"nulls_not_distinct": True}, False),
    ({"full": False}, False), ({"plain": False}, False),
    ({"keys": ["create_key_hash", "organization_id"]}, False),
    ({"total_count": 3}, False),
])
def test_pg_metadata_fail_closed(change, valid):
    conn = FakePG([PG_INDEX | change])
    if valid:
        verify_event_create_schema(conn)
        assert len(conn.queries) == 2
    else:
        with pytest.raises(RuntimeError, match="Event create schema"):
            verify_event_create_schema(conn)


def test_missing_pg_metadata_is_not_ready():
    with pytest.raises(RuntimeError, match="Event create schema"):
        verify_event_create_schema(FakePG([]))
    with pytest.raises(RuntimeError, match="Event create schema"):
        verify_event_create_schema(FakePG([PG_INDEX], []))


def test_unknown_engine_is_not_ready():
    with pytest.raises(RuntimeError, match="Event create schema"):
        verify_event_create_schema(SimpleNamespace(dialect=SimpleNamespace(name="other")))


def _assert_startup_gates_capability(engine, monkeypatch, drift_sql):
    from fastapi.testclient import TestClient
    from sqlalchemy.orm import sessionmaker

    from booker_api import main
    from booker_api.routers import identity

    monkeypatch.setattr(main, "engine", engine)
    sessions = sessionmaker(bind=engine)
    monkeypatch.setattr(main, "SessionLocal", sessions)
    monkeypatch.setattr(identity, "SessionLocal", sessions)
    # A fresh startup must migrate the selected engine before advertising.
    with TestClient(main.app) as client:
        assert client.get("/health").json() == {
            "ok": True, "event_create_idempotency_v1": True,
        }
    assert main.app.state.event_create_idempotency_v1 is False

    # Same named index with incompatible semantics must never advertise readiness.
    with engine.begin() as connection:
        connection.exec_driver_sql("DROP INDEX uq_events_org_create_key")
        connection.exec_driver_sql(drift_sql)
    monkeypatch.setattr(main.app.state, "event_create_idempotency_v1", True)
    with pytest.raises(RuntimeError, match="Event create schema"), TestClient(main.app):
        pytest.fail("Startup proceeded with invalid event create schema")
    assert main.app.state.event_create_idempotency_v1 is False


def test_sqlite_startup_gates_capability_on_actual_schema(tmp_path, monkeypatch):
    from booker_api.db import make_engine

    engine = make_engine(f"sqlite:///{tmp_path / 'startup.sqlite'}")
    try:
        _assert_startup_gates_capability(
            engine, monkeypatch,
            "CREATE INDEX uq_events_org_create_key ON events(organization_id,create_key_hash)",
        )
    finally:
        engine.dispose()


@pytest.mark.postgres_integration
def test_postgres_startup_gates_capability_on_actual_schema(monkeypatch):
    import os

    from tests.postgres_harness import isolated_postgres_schema

    dsn = os.environ.get("TEST_POSTGRES_DSN", "")
    if not dsn:
        pytest.skip("TEST_POSTGRES_DSN absent: real PostgreSQL integration not run")
    with isolated_postgres_schema(dsn) as (engine, _config, _schema):
        _assert_startup_gates_capability(
            engine, monkeypatch,
            "CREATE UNIQUE INDEX uq_events_org_create_key "
            "ON events(organization_id,create_key_hash) NULLS NOT DISTINCT",
        )
