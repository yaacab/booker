"""Startup-only schema proof for the proposed event-create idempotency contract.

The caller owns the connection and must finish migrations first. Validation does
not activate the public capability or claim the matching handler is implemented.
PostgreSQL metadata requires PostgreSQL 15+ (the release target is 16).
"""

from sqlalchemy import text

_COLUMNS = {"create_key_hash", "create_fingerprint"}
_KEYS = ["organization_id", "create_key_hash"]
_INDEX = "uq_events_org_create_key"


def _require(condition: bool) -> None:
    if not condition:
        raise RuntimeError("Event create schema is not ready")


def _verify_sqlite(conn) -> None:
    columns = {
        row["name"]: row
        for row in conn.exec_driver_sql("PRAGMA table_xinfo('events')").mappings()
        if row["name"] in _COLUMNS
    }
    _require(set(columns) == _COLUMNS)
    _require(all(
        row["type"].upper().replace(" ", "") == "VARCHAR(64)"
        and row["notnull"] == 0 and row["hidden"] == 0
        for row in columns.values()
    ))
    indexes = [
        row for row in conn.exec_driver_sql("PRAGMA index_list('events')").mappings()
        if row["name"] == _INDEX
    ]
    _require(len(indexes) == 1 and indexes[0]["unique"] == 1 and indexes[0]["partial"] == 0)
    keys = sorted(
        (row for row in
         conn.exec_driver_sql("PRAGMA index_xinfo('uq_events_org_create_key')").mappings()
         if row["key"] == 1),
        key=lambda row: row["seqno"],
    )
    _require([row["name"] for row in keys] == _KEYS)
    _require(all(row["cid"] >= 0 and row["coll"].upper() == "BINARY" for row in keys))
    # SQLite full UNIQUE indexes allow distinct NULL keys.


def _verify_pg(conn) -> None:
    # to_regclass resolves the same search_path relation the unqualified handler uses.
    columns = conn.execute(text("""
        SELECT a.attname::text AS name,
               pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
               NOT a.attnotnull AS nullable
        FROM pg_catalog.pg_attribute AS a
        WHERE a.attrelid = pg_catalog.to_regclass('events')
          AND a.attnum > 0 AND NOT a.attisdropped
          AND a.attname IN ('create_key_hash', 'create_fingerprint')
    """)).mappings().all()
    _require(len(columns) == 2 and {row["name"] for row in columns} == _COLUMNS)
    _require(all(
        row["type"] == "character varying(64)" and row["nullable"] is True
        for row in columns
    ))
    indexes = conn.execute(text("""
        SELECT i.indisunique AS "unique", i.indisvalid AS valid,
               i.indisready AS ready, i.indislive AS live,
               i.indimmediate AS immediate, i.indnullsnotdistinct AS nulls_not_distinct,
               i.indpred IS NULL AS full, i.indexprs IS NULL AS plain,
               i.indnkeyatts AS key_count, i.indnatts AS total_count,
               ARRAY(
                   SELECT a.attname::text
                   FROM unnest(i.indkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
                   JOIN pg_catalog.pg_attribute AS a
                     ON a.attrelid = i.indrelid AND a.attnum = k.attnum
                   ORDER BY k.ord
               ) AS keys
        FROM pg_catalog.pg_index AS i
        JOIN pg_catalog.pg_class AS ix ON ix.oid = i.indexrelid
        WHERE i.indrelid = pg_catalog.to_regclass('events')
          AND ix.relname = 'uq_events_org_create_key'
    """)).mappings().all()
    _require(len(indexes) == 1)
    index = indexes[0]
    _require(all(index[name] is True for name in (
        "unique", "valid", "ready", "live", "immediate", "full", "plain",
    )))
    _require(index["nulls_not_distinct"] is False)
    _require(index["key_count"] == index["total_count"] == 2 and index["keys"] == _KEYS)


def verify_event_create_schema(connection) -> None:
    """Return normally only for the exact actual schema; errors block activation."""
    if connection.dialect.name == "sqlite":
        _verify_sqlite(connection)
    elif connection.dialect.name == "postgresql":
        _verify_pg(connection)
    else:
        _require(False)
