"""Source snapshot evidence for an explicitly isolated synthetic PG fixture.

This module opens no connections and invokes no subprocesses. No production
backup path calls it. The future isolated harness owns/proves source identity,
provides a dedicated idle autocommit psycopg connection, and owns the synchronous
dump runner and its private output file. See collect_pg_snapshot_evidence.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path
from subprocess import CompletedProcess

_SCHEMA = re.compile(r"booker_it_[0-9a-f]{32}")
_SNAPSHOT = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{8}-[1-9][0-9]{0,9}")
_REVISION = re.compile(r"[A-Za-z0-9_]{1,64}")
_MAX_REVISIONS = 64
_COUNT_TABLES = ("users", "organizations", "support_tickets")


def _require(condition, message: str) -> None:
    if not condition:
        raise ValueError(message)


def _canonical_digest(value: dict) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def _canonical_revisions(values: list[str]) -> str:
    _require(0 < len(values) <= _MAX_REVISIONS and all(
        isinstance(value, str) and _REVISION.fullmatch(value) and value.lower() != "unknown"
        for value in values
    ), "invalid schema revision set")
    _require(len(set(values)) == len(values), "duplicate schema revision")
    return ",".join(sorted(values))


def _single_row(connection, query: str, params: tuple = ()) -> tuple:
    rows = connection.execute(query, params).fetchall()
    _require(len(rows) == 1, "expected exactly one aggregate row")
    return rows[0]


def _aggregate(connection, query: str, params: tuple = ()) -> int:
    (count,) = _single_row(connection, query, params)
    _require(type(count) is int and count >= 0, "invalid aggregate")
    return count


def _fixture_guard(connection, schema: str, expected_revision: str) -> None:
    _require(os.environ.get("BOOKER_RUNTIME_ENV") == "test", "synthetic test runtime required")
    _require(connection.info.host == "127.0.0.1" and connection.info.dbname == "booker_test",
             "dedicated loopback test fixture required")
    _require(_SCHEMA.fullmatch(schema), "unique fixture schema required")
    _require(connection.autocommit is True and not connection.closed
             and connection.info.transaction_status.name == "IDLE", "idle source connection required")
    _require(_canonical_revisions(expected_revision.split(",")) == expected_revision,
             "expected known canonical schema revision")


def collect_pg_snapshot_evidence(
    connection, *, schema: str, expected_schema_revision: str,
    dump_runner: Callable[[tuple[str, ...]], CompletedProcess],
) -> tuple[dict, str]:
    """Collect authenticated-manifest fields from the same exported dump snapshot.

    Inputs are caller-owned, already-proven disposable CI/fake fixture connection
    and trusted synchronous runner; no arbitrary schema, SQL or PG arguments.
    Runner receives exactly three fixed flags, must execute pg_dump against the
    same fixture (connection via caller-controlled isolated environment, private
    dump output via redirected stdout), enforce a bounded timeout, and return
    its actual CompletedProcess.
    Its argv must be pg_dump plus exactly those flags. This function checks the
    receipt and open transaction; a fake or lying runner cannot prove a dump.
    The future harness must also prove output identity/hash and isolation.

    Returns (postgresql_verification dict, canonical SHA-256), only on completed
    read-only snapshot transaction. No credential, raw rows, snapshot id,
    fixture IDs or dump bytes are returned. No source watermark/RPO is inferred.
    """
    try:
        _fixture_guard(connection, schema, expected_schema_revision)
        with connection.transaction():
            connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            connection.execute("SET LOCAL statement_timeout = '30s'")
            snapshot, started = _single_row(
                connection, "SELECT pg_export_snapshot(), transaction_timestamp()",
            )
            _require(isinstance(snapshot, str) and _SNAPSHOT.fullmatch(snapshot),
                     "invalid exported snapshot")
            _require(isinstance(started, datetime) and started.utcoffset() is not None,
                     "snapshot transaction timestamp must be timezone aware")

            # Schema passed strict fixture grammar, never interpolated from arbitrary input.
            prefix = f'"{schema}".'
            rows = connection.execute(
                f'SELECT version_num FROM {prefix}"alembic_version" '
                f"ORDER BY version_num LIMIT {_MAX_REVISIONS + 1}",
            ).fetchall()
            revision = _canonical_revisions([value for (value,) in rows])
            _require(revision == expected_schema_revision, "unexpected source schema revision")
            counts = {
                table: _aggregate(connection, f'SELECT COUNT(*) FROM {prefix}"{table}"')
                for table in _COUNT_TABLES
            }
            marker_count = _aggregate(
                connection,
                f'SELECT COUNT(*) FROM {prefix}"users" AS u '
                f'JOIN {prefix}"support_tickets" AS t ON t.author_user_id = u.id '
                "WHERE u.id = %s AND t.id = %s AND t.category = %s AND t.status = %s",
                ("pg-user", "pg-ticket", "other", "open"),
            )
            _require(marker_count == 1, "synthetic support marker relationship missing or ambiguous")
            _require(counts["users"] >= 1 and counts["support_tickets"] >= 1,
                     "synthetic marker and aggregate counts disagree")

            dump_args = ("--format=custom", f"--snapshot={snapshot}", f"--schema={schema}")
            receipt = dump_runner(dump_args)
            argv = receipt.args
            _require(isinstance(argv, (tuple, list)) and len(argv) == len(dump_args) + 1
                     and isinstance(argv[0], str) and Path(argv[0]).name == "pg_dump"
                     and tuple(argv[1:]) == dump_args,
                     "dump runner did not execute the exported snapshot flags")
            _require(type(receipt.returncode) is int and receipt.returncode == 0,
                     "snapshot dump failed")
            _require(connection.info.transaction_status.name == "INTRANS",
                     "source snapshot transaction ended before dump completed")
            verification = {
                "version": 1,
                "schema_revision": revision,
                "table_counts": counts,
                "synthetic_marker_sha256": _canonical_digest({
                    "fixture": "pg-support-marker-v1", "matched": marker_count,
                }),
                "snapshot_started_at": started.astimezone(timezone.utc).isoformat(),
            }
        _require(connection.info.transaction_status.name == "IDLE",
                 "source snapshot transaction did not finish")
        return verification, _canonical_digest(verification)
    except Exception:  # noqa: BLE001 - redacted fail-closed boundary; no successful evidence
        raise RuntimeError("PostgreSQL source snapshot evidence failed") from None
