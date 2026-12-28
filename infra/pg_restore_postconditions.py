"""L03 synthetic target postconditions; no connections opened and no PG tools."""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat
from datetime import datetime
from pathlib import Path, PurePosixPath

from pg_snapshot_evidence import _COUNT_TABLES, _canonical_digest, _canonical_revisions

_SCHEMA = re.compile(r"booker_it_[0-9a-f]{32}")
_HEX64 = re.compile(r"[0-9a-f]{64}")
_MAX_FILES = 100_000
_MAX_MANIFEST_BYTES = 4 * 1024 * 1024
_BINDING_FIELDS = (
    "archive_id", "created_at", "db_engine", "source_environment",
    "encryption", "schema_revision", "attachments",
)


def _require(condition) -> None:
    if not condition:
        raise ValueError("invalid PostgreSQL restore postcondition")


def _digest(value: object) -> bool:
    return isinstance(value, str) and _HEX64.fullmatch(value) is not None


def _private_directory(path: Path) -> None:
    _require(path.is_absolute() and path.resolve(strict=True) == path)
    metadata = path.lstat()
    _require(stat.S_ISDIR(metadata.st_mode) and metadata.st_uid == os.geteuid()
             and not metadata.st_mode & 0o077)


def _regular_reader(path: Path):
    # The caller owns an immutable, private result tree; do not follow a substituted file.
    metadata = path.lstat()
    _require(stat.S_ISREG(metadata.st_mode) and metadata.st_uid == os.geteuid()
             and metadata.st_nlink == 1)
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    source = os.fdopen(descriptor, "rb")
    try:
        actual = os.fstat(source.fileno())
        _require(stat.S_ISREG(actual.st_mode) and actual.st_nlink == 1
                 and actual.st_uid == os.geteuid()
                 and (actual.st_dev, actual.st_ino) == (metadata.st_dev, metadata.st_ino))
        return source
    except Exception:
        source.close()
        raise


def _attachment_summary(entries: list[dict]) -> dict:
    return {
        "count": len(entries),
        "bytes": sum(entry["size"] for entry in entries),
        "identity_sha256": hashlib.sha256(
            json.dumps(entries, sort_keys=True, separators=(",", ":")).encode()
        ).hexdigest(),
    }


def _valid_summary(summary: dict) -> bool:
    return (
        isinstance(summary, dict) and set(summary) == {"count", "bytes", "identity_sha256"}
        and all(type(summary[field]) is int and summary[field] >= 0
                for field in ("count", "bytes"))
        and _digest(summary["identity_sha256"])
    )


def _manifest_and_uploads(result_dir: Path, selected_backup: dict) -> tuple[dict, str, str, dict]:
    _private_directory(result_dir)
    _private_directory(result_dir / "uploads")
    with _regular_reader(result_dir / "backup-manifest.json") as source:
        raw = source.read(_MAX_MANIFEST_BYTES + 1)
    _require(len(raw) <= _MAX_MANIFEST_BYTES)
    manifest_digest = hashlib.sha256(raw).hexdigest()
    _require(manifest_digest == selected_backup["manifest_sha256"])
    manifest = json.loads(raw)
    _require(type(manifest["version"]) is int and manifest["version"] == 2)
    _require(all(manifest[field] == selected_backup[field] for field in _BINDING_FIELDS))
    _require(manifest["db_engine"] == "postgresql"
             and manifest["source_environment"] == "test"
             and manifest["encryption"] == "sealed-aes-256-gcm-v1")
    source = manifest["postgresql_verification"]
    _require(type(source["version"]) is int and source["version"] == 1
             and source["schema_revision"] == manifest["schema_revision"])
    revision = _canonical_revisions(source["schema_revision"].split(","))
    _require(revision == source["schema_revision"])
    counts = source["table_counts"]
    _require(isinstance(counts, dict) and set(counts) == set(_COUNT_TABLES)
             and all(type(value) is int and value >= 0 for value in counts.values())
             and counts["users"] >= 1 and counts["support_tickets"] >= 1)
    _require(_digest(source["synthetic_marker_sha256"]))
    snapshot_started = datetime.fromisoformat(source["snapshot_started_at"])
    created = datetime.fromisoformat(manifest["created_at"])
    _require(snapshot_started.utcoffset() is not None and created.utcoffset() is not None
             and snapshot_started.utcoffset().total_seconds() == 0
             and created.utcoffset().total_seconds() == 0 and snapshot_started <= created)
    source_digest = _canonical_digest(source)
    _require(source_digest == selected_backup["postgresql_verification_sha256"])

    files = manifest["files"]
    _require(isinstance(files, list) and len(files) <= _MAX_FILES)
    expected: dict[str, dict] = {}
    upload_entries = []
    limit = os.environ.get("BOOKER_BACKUP_MAX_RESTORE_BYTES", str(20 * 1024 * 1024 * 1024))
    _require(limit.isdecimal() and int(limit) >= 1024)
    for entry in files:
        _require(isinstance(entry, dict) and set(entry) == {"path", "size", "sha256"})
        name = entry["path"]
        rel = PurePosixPath(name)
        _require(name and name == rel.as_posix() and not rel.is_absolute() and ".." not in rel.parts
                 and name not in expected and type(entry["size"]) is int and entry["size"] >= 0
                 and _digest(entry["sha256"]))
        _require(name == "booker.dump" or (name.startswith("uploads/") and len(rel.parts) > 1))
        expected[name] = entry
        if name.startswith("uploads/"):
            upload_entries.append(entry)
    _require("booker.dump" in expected)
    _require(sum(entry["size"] for entry in expected.values()) <= int(limit))
    _require(_valid_summary(manifest["attachments"]) and _valid_summary(selected_backup["attachments"])
             and manifest["attachments"] == _attachment_summary(upload_entries))
    actual: dict[str, dict] = {}
    nodes = 0
    def traversal_error(error):
        raise error

    for directory, dirs, names in os.walk(
        result_dir / "uploads", followlinks=False, onerror=traversal_error,
    ):
        for name in dirs:
            _private_directory(Path(directory) / name)
        for name in names:
            item = Path(directory) / name
            relative = item.relative_to(result_dir).as_posix()
            _require(relative in expected and relative not in actual)
            digest = hashlib.sha256()
            count = 0
            with _regular_reader(item) as handle:
                for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                    count += len(chunk)
                    _require(count <= expected[relative]["size"])
                    digest.update(chunk)
            actual[relative] = {"path": relative, "size": count, "sha256": digest.hexdigest()}
            _require(actual[relative] == expected[relative])
        nodes += len(names) + len(dirs)
        _require(nodes <= _MAX_FILES)
    _require(set(actual) == {entry["path"] for entry in upload_entries})
    # Preserve the authenticated manifest list order, not directory traversal order.
    summary = _attachment_summary([actual[entry["path"]] for entry in upload_entries])
    _require(summary == manifest["attachments"])
    return source, manifest_digest, source_digest, summary


def _single_row(connection, query: str, params: tuple = ()) -> tuple:
    rows = connection.execute(query, params).fetchall()
    _require(len(rows) == 1)
    return rows[0]


def _aggregate(connection, query: str, params: tuple = ()) -> int:
    (count,) = _single_row(connection, query, params)
    _require(type(count) is int and count >= 0)
    return count


def _check_database(connection, schema: str, expected_source: dict) -> str:
    prefix = f'"{schema}".'
    revisions = connection.execute(
        f'SELECT version_num FROM {prefix}"alembic_version" ORDER BY version_num LIMIT 65',
    ).fetchall()
    revision = _canonical_revisions([value for (value,) in revisions])
    _require(revision == expected_source["schema_revision"])
    counts = {
        table: _aggregate(connection, f'SELECT COUNT(*) FROM {prefix}"{table}"')
        for table in _COUNT_TABLES
    }
    _require(counts == expected_source["table_counts"])
    marker_count = _aggregate(
        connection,
        f'SELECT COUNT(*) FROM {prefix}"users" AS u '
        f'JOIN {prefix}"support_tickets" AS t ON t.author_user_id = u.id '
        "WHERE u.id = %s AND t.id = %s AND t.category = %s AND t.status = %s",
        ("pg-user", "pg-ticket", "other", "open"),
    )
    _require(marker_count == 1 and _canonical_digest({
        "fixture": "pg-support-marker-v1", "matched": marker_count,
    }) == expected_source["synthetic_marker_sha256"])
    _require(_aggregate(connection,
        f'SELECT COUNT(*) FROM {prefix}"support_tickets" AS t '
        f'LEFT JOIN {prefix}"users" AS u ON u.id = t.author_user_id WHERE u.id IS NULL',
    ) == 0)
    _require(_aggregate(connection,
        "SELECT COUNT(*) FROM pg_catalog.pg_constraint c "
        "JOIN pg_catalog.pg_class r ON r.oid = c.conrelid "
        "JOIN pg_catalog.pg_namespace n ON n.oid = r.relnamespace "
        "WHERE n.nspname = %s AND NOT c.convalidated",
        (schema,),
    ) == 0)
    _require(_aggregate(connection,
        "SELECT COUNT(*) FROM pg_catalog.pg_index i "
        "JOIN pg_catalog.pg_class r ON r.oid = i.indrelid "
        "JOIN pg_catalog.pg_namespace n ON n.oid = r.relnamespace "
        "WHERE n.nspname = %s AND NOT (i.indisvalid AND i.indisready AND i.indislive)",
        (schema,),
    ) == 0)
    _require(_aggregate(connection,
        "SELECT COUNT(DISTINCT r.relname) FROM pg_catalog.pg_index i "
        "JOIN pg_catalog.pg_class r ON r.oid = i.indrelid "
        "JOIN pg_catalog.pg_namespace n ON n.oid = r.relnamespace "
        "WHERE n.nspname = %s AND r.relname IN ('users', 'organizations', 'support_tickets') "
        "AND i.indisprimary AND i.indisvalid AND i.indisready AND i.indislive",
        (schema,),
    ) == len(_COUNT_TABLES))
    # Verify the expected relationship actually has a validated FK, not just no orphans.
    _require(_aggregate(connection,
        "SELECT COUNT(*) FROM pg_catalog.pg_constraint c "
        "JOIN pg_catalog.pg_class r ON r.oid = c.conrelid "
        "JOIN pg_catalog.pg_namespace n ON n.oid = r.relnamespace "
        "JOIN pg_catalog.pg_class p ON p.oid = c.confrelid "
        "JOIN pg_catalog.pg_namespace pn ON pn.oid = p.relnamespace "
        "JOIN pg_catalog.pg_attribute ra ON ra.attrelid = r.oid AND ra.attname = 'author_user_id' "
        "JOIN pg_catalog.pg_attribute pa ON pa.attrelid = p.oid AND pa.attname = 'id' "
        "WHERE n.nspname = %s AND pn.nspname = %s AND r.relname = 'support_tickets' "
        "AND p.relname = 'users' AND c.contype = 'f' AND c.convalidated "
        "AND c.conkey = ARRAY[ra.attnum] AND c.confkey = ARRAY[pa.attnum]",
        (schema, schema),
    ) >= 1)
    return revision


def _target_guard(connection, expected, target_digest: str) -> None:
    _require(_digest(target_digest) and re.fullmatch(r"[0-9a-f]{32}", expected.run_id))
    _require(expected.database_name == "booker_restore_test_" + expected.run_id
             and expected.username == "booker_restore" and expected.port == 5432
             and type(expected.database_oid) is int and 0 < expected.database_oid <= 2**32 - 1
             and expected.listen_addresses == "" and expected.inet_server_addr is None
             and re.fullmatch(r"[0-9]{1,20}", expected.system_identifier))
    for directory in (expected.data_directory, expected.socket_directory):
        _private_directory(Path(directory))
        _require(Path("/tmp") in Path(directory).parents)
    _require(Path(expected.data_directory).parent == Path(expected.socket_directory).parent
             and Path(expected.data_directory) != Path(expected.socket_directory))
    _require(connection.autocommit is True and not connection.closed
             and connection.info.transaction_status.name == "IDLE"
             and connection.info.host == str(expected.socket_directory)
             and connection.info.dbname == expected.database_name
             and connection.info.user == expected.username and connection.info.port == expected.port)


def _observe_target(connection, expected, target_digest: str) -> str:
    row = _single_row(
        connection,
        "SELECT current_database(), (pg_catalog.pg_control_system()).system_identifier::text, "
        "current_setting('data_directory'), current_setting('unix_socket_directories'), "
        "(SELECT oid::bigint FROM pg_catalog.pg_database WHERE datname=current_database()), "
        "current_setting('port')::int, current_user, current_setting('listen_addresses'), "
        "inet_server_addr()::text, current_setting('server_version')",
    )
    _require(row == (
        expected.database_name, expected.system_identifier, str(expected.data_directory),
        str(expected.socket_directory), expected.database_oid, expected.port, expected.username,
        "", None, expected.server_version,
    ))
    digest = _canonical_digest({
        "run_id": expected.run_id, "database_name": row[0], "system_identifier": row[1],
        "data_directory": row[2], "socket_directory": row[3],
    })
    _require(digest == target_digest)
    return digest


def verify_pg_restore_postconditions(
    connection, *, schema: str, expected_target,
    expected_target_identity_sha256: str, result_dir: Path, selected_backup: dict,
) -> dict:
    """Verify one isolated restored synthetic fixture, using an injected idle connection.

    While the controller-owned disposable target context remains alive, obtain its
    immutable TargetIdentity via target.assert_identity() and use the context's
    target_identity_sha256. Connect only through its private Unix socket using
    the controller's fixture privileges; this helper does not open a connection.
    The controller must have verified the selected archive, unsealed/extracted
    authenticated manifest, and completed single-transaction restore; result_dir
    is the still-private extracted tree. Re-read target identity before querying
    any application tables and again before committing the read-only transaction.
    Returns only observed bound digests/attachments/revision and these five verified
    booleans. Does not verify dump execution/AEAD independently, publish a marker,
    or prove successful cleanup (the owning context must do that after this call).
    """
    try:
        # Source snapshot collector currently supports only synthetic test fixtures.
        _require(os.environ.get("BOOKER_RUNTIME_ENV") == "test" and _SCHEMA.fullmatch(schema))
        _require(type(selected_backup["version"]) is int and selected_backup["version"] == 2
                 and selected_backup["kind"] == "backup"
                 and selected_backup["status"] == "ok")
        _target_guard(connection, expected_target, expected_target_identity_sha256)
        source, manifest_digest, snapshot_digest, summary = _manifest_and_uploads(
            result_dir, selected_backup,
        )
        with connection.transaction():
            connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            connection.execute("SET LOCAL statement_timeout = '30s'")
            identity_digest = _observe_target(
                connection, expected_target, expected_target_identity_sha256,
            )
            revision = _check_database(connection, schema, source)
            _require(_observe_target(connection, expected_target, identity_digest) == identity_digest)
            _require(connection.info.transaction_status.name == "INTRANS")
        _require(connection.info.transaction_status.name == "IDLE")
        return {
            "manifest_sha256": manifest_digest,
            "postgresql_verification_sha256": snapshot_digest,
            "schema_revision": revision, "attachments": summary,
            "target_identity_sha256": identity_digest,
            **dict.fromkeys(("schema", "marker", "constraints", "uploads", "isolation"), True),
        }
    except Exception:  # noqa: BLE001 - prevent disclosure of DB paths/rows/SQL diagnostics
        raise RuntimeError("PostgreSQL restore postconditions failed") from None
