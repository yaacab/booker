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
