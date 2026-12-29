"""L03 postconditions on an injected fake connection and private synthetic files."""

import hashlib
import importlib
import json
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace

import pytest

INFRA = Path(__file__).resolve().parents[3] / "infra"
SCHEMA = "booker_it_" + "a" * 32
REVISION = "a1b2,c3d4"
COUNTS = {"users": 2, "organizations": 1, "support_tickets": 1}


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


class FakeConnection:
    def __init__(self, target):
        self.autocommit = True
        self.closed = False
        self.info = SimpleNamespace(
            host=str(target.socket_directory), dbname=target.database_name,
            user=target.username, port=target.port, transaction_status=SimpleNamespace(name="IDLE"),
        )
        self.identity = (
            target.database_name, target.system_identifier, str(target.data_directory),
            str(target.socket_directory), target.database_oid, target.port, target.username,
            "", None, target.server_version,
        )
        self.revisions = [(revision,) for revision in REVISION.split(",")]
        self.counts = dict(COUNTS)
        self.marker_count = 1
        self.orphans = self.invalid_constraints = self.invalid_indexes = 0
        self.primary_indexes = 3
        self.foreign_keys = 1
        self.queries = []
        self.identity_reads = 0
        self.changed_identity = False
        self.fail_query = False

    @contextmanager
    def transaction(self):
        assert self.info.transaction_status.name == "IDLE"
        self.info.transaction_status.name = "INTRANS"
        try:
            yield
        finally:
            self.info.transaction_status.name = "IDLE"

    def execute(self, query, params=()):
        assert self.info.transaction_status.name == "INTRANS"
        self.queries.append((query, params))
        if query.startswith("SET TRANSACTION"):
            assert len(self.queries) == 1
            rows = []
        elif query.startswith("SET LOCAL"):
            rows = []
        elif query.startswith("SELECT current_database()"):
            self.identity_reads += 1
            identity = self.identity
            if self.changed_identity and self.identity_reads == 2:
                identity = ("different-db", *identity[1:])
            rows = [identity]
        elif self.fail_query:
            raise OSError("private diagnostic never returned")
        elif '"alembic_version"' in query:
            rows = self.revisions
        elif "LEFT JOIN" in query:
            rows = [(self.orphans,)]
        elif "pg_catalog.pg_constraint" in query:
            rows = [(self.foreign_keys if "c.contype" in query else self.invalid_constraints,)]
        elif "pg_catalog.pg_index" in query:
            rows = [(self.primary_indexes if "DISTINCT" in query else self.invalid_indexes,)]
        elif " JOIN " in query:
            assert params == ("pg-user", "pg-ticket", "other", "open")
            rows = [(self.marker_count,)]
        elif "COUNT(*)" in query:
            table = next(name for name in self.counts if f'"{name}"' in query)
            rows = [(self.counts[table],)]
        else:
            raise AssertionError("query outside allowlist")
        return SimpleNamespace(fetchall=lambda: rows)


@pytest.fixture
def prepared(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(INFRA))
    monkeypatch.setenv("BOOKER_RUNTIME_ENV", "test")
    module = importlib.import_module("pg_restore_postconditions")
    run_id = "1" * 32
    root = tmp_path / "target"
    root.mkdir(mode=0o700)
    for name in ("data", "socket"):
        (root / name).mkdir(mode=0o700)
    target = SimpleNamespace(
        run_id=run_id, database_name="booker_restore_test_" + run_id,
        system_identifier="1234567890123456", data_directory=root / "data",
        socket_directory=root / "socket", database_oid=12345, port=5432,
        username="booker_restore", listen_addresses="", inet_server_addr=None,
        server_version="16.16",
    )
    target_digest = _digest({
        "run_id": target.run_id, "database_name": target.database_name,
        "system_identifier": target.system_identifier,
        "data_directory": str(target.data_directory), "socket_directory": str(target.socket_directory),
    })
    result = tmp_path / "result"
    result.mkdir(mode=0o700)
    (result / "uploads").mkdir(mode=0o700)
    # Reverse manifest upload order on purpose; digest uses authenticated list order.
    entries = []
    for name, value in (("uploads/z", b"second"), ("booker.dump", b"fake"), ("uploads/a", b"first")):
        (result / name).write_bytes(value)
        entries.append({"path": name, "size": len(value), "sha256": hashlib.sha256(value).hexdigest()})
    uploads = [entry for entry in entries if entry["path"].startswith("uploads/")]
    attachments = {"count": 2, "bytes": 11, "identity_sha256": _digest(uploads)}
    verification = {
        "version": 1, "schema_revision": REVISION, "table_counts": dict(COUNTS),
        "synthetic_marker_sha256": _digest({"fixture": "pg-support-marker-v1", "matched": 1}),
        "snapshot_started_at": "2026-12-26T01:00:00+00:00",
    }
    manifest = {
        "version": 2, "archive_id": "d7323720-98ca-4b07-a667-d50e98910a58",
        "created_at": "2026-12-26T01:01:00+00:00", "db_engine": "postgresql",
        "source_environment": "test", "encryption": "sealed-aes-256-gcm-v1",
        "schema_revision": REVISION, "attachments": attachments, "files": entries,
        "postgresql_verification": verification,
    }
    marker = {"version": 2, "kind": "backup", "status": "ok",
              **{name: manifest[name] for name in module._BINDING_FIELDS}}

    def bind():
        raw = json.dumps(manifest).encode()
        (result / "backup-manifest.json").write_bytes(raw)
        marker["manifest_sha256"] = hashlib.sha256(raw).hexdigest()
        marker["postgresql_verification_sha256"] = _digest(verification)

    bind()
    args = {"schema": SCHEMA, "expected_target": target,
            "expected_target_identity_sha256": target_digest,
            "result_dir": result, "selected_backup": marker}
    return module.verify_pg_restore_postconditions, FakeConnection(target), args, manifest, bind


def test_restored_postconditions_matches_bound_snapshot(prepared):
    verify, connection, args, manifest, _ = prepared
    observed = verify(connection, **args)
    assert observed == {
        "manifest_sha256": args["selected_backup"]["manifest_sha256"],
        "postgresql_verification_sha256": args["selected_backup"]["postgresql_verification_sha256"],
        "schema_revision": REVISION, "attachments": manifest["attachments"],
        "target_identity_sha256": args["expected_target_identity_sha256"],
        **dict.fromkeys(("schema", "marker", "constraints", "uploads", "isolation"), True),
    }
    assert connection.queries[0][0] == "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"
    assert connection.identity_reads == 2
    assert connection.info.transaction_status.name == "IDLE"
    assert "pg-ticket" not in json.dumps(observed) and "uploads/" not in json.dumps(observed)
    assert str(args["expected_target"].data_directory) not in json.dumps(observed)


@pytest.mark.parametrize("defect", [
    "wrong_socket", "wrong_identity", "wrong_digest", "changed_identity", "unknown_schema",
    "wrong_revision", "duplicate_revision", "wrong_counts", "bool_count", "marker_missing",
    "orphan", "constraint", "index", "primary_index_missing", "fk_missing", "query_failure",
    "missing_upload", "tampered_upload", "extra_upload", "symlink_upload", "hardlink_upload",
    "wrong_manifest", "wrong_snapshot", "unknown_snapshot_revision", "bad_source_env",
])
def test_restored_postconditions_fails_closed(prepared, defect):
    verify, connection, args, manifest, bind = prepared
    result = args["result_dir"]
    if defect == "wrong_socket":
        connection.info.host = "/tmp/wrong"
    elif defect == "wrong_identity":
        connection.identity = ("wrong-db", *connection.identity[1:])
    elif defect == "wrong_digest":
        args["expected_target_identity_sha256"] = "0" * 64
    elif defect == "changed_identity":
        connection.changed_identity = True
    elif defect == "unknown_schema":
        args["schema"] = "public"
    elif defect == "wrong_revision":
        connection.revisions = [("a1b2",)]
    elif defect == "duplicate_revision":
        connection.revisions.append(connection.revisions[0])
    elif defect == "wrong_counts":
        connection.counts["users"] = 3
    elif defect == "bool_count":
        connection.counts["organizations"] = True
    elif defect == "marker_missing":
        connection.marker_count = 0
    elif defect == "orphan":
        connection.orphans = 1
    elif defect == "constraint":
        connection.invalid_constraints = 1
    elif defect == "index":
        connection.invalid_indexes = 1
    elif defect == "primary_index_missing":
        connection.primary_indexes = 2
    elif defect == "fk_missing":
        connection.foreign_keys = 0
    elif defect == "query_failure":
        connection.fail_query = True
    elif defect == "missing_upload":
        (result / "uploads/a").unlink()
    elif defect == "tampered_upload":
        (result / "uploads/a").write_bytes(b"other")
    elif defect == "extra_upload":
        (result / "uploads/extra").write_bytes(b"extra")
    elif defect == "symlink_upload":
        (result / "uploads/a").unlink()
        (result / "uploads/a").symlink_to(result / "uploads/z")
    elif defect == "hardlink_upload":
        (result / "uploads/a").unlink()
        (result / "uploads/a").hardlink_to(result / "uploads/z")
    elif defect == "wrong_manifest":
        args["selected_backup"]["manifest_sha256"] = "0" * 64
    elif defect == "wrong_snapshot":
        args["selected_backup"]["postgresql_verification_sha256"] = "0" * 64
    elif defect == "unknown_snapshot_revision":
        manifest["schema_revision"] = manifest["postgresql_verification"]["schema_revision"] = "unknown"
        args["selected_backup"]["schema_revision"] = "unknown"
        bind()
    elif defect == "bad_source_env":
        args["selected_backup"]["source_environment"] = manifest["source_environment"] = "production"
        bind()
    with pytest.raises(RuntimeError, match="PostgreSQL restore postconditions failed"):
        verify(connection, **args)
    if defect in {"wrong_identity", "wrong_digest", "wrong_socket"}:
        assert not any('"alembic_version"' in query for query, _ in connection.queries)
    assert connection.info.transaction_status.name == "IDLE"
