"""Fake connection/runner checks for source PG snapshot evidence; no server or tools."""

import hashlib
import importlib
import json
import os
import tarfile
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from subprocess import CompletedProcess
from types import SimpleNamespace

import pytest

INFRA = Path(__file__).resolve().parents[3] / "infra"
SCHEMA = "booker_it_" + "a" * 32
REVISION = "c13a45b67c89"
SNAPSHOT = "00000003-0000001B-1"
TIME = datetime(2026, 12, 26, 12, 0, tzinfo=timezone(timedelta(hours=3)))


@pytest.fixture
def builder(monkeypatch):
    monkeypatch.syspath_prepend(str(INFRA))
    monkeypatch.setenv("BOOKER_RUNTIME_ENV", "test")
    return importlib.import_module("pg_snapshot_evidence").collect_pg_snapshot_evidence


class FakeConnection:
    def __init__(self):
        self.autocommit = True
        self.info = SimpleNamespace(
            dbname="booker_test", host="127.0.0.1",
            transaction_status=SimpleNamespace(name="IDLE"),
        )
        self.closed = False
        self.queries = []
        self.events = []
        self.revisions = [(REVISION,)]
        self.counts = {"users": 2, "organizations": 1, "support_tickets": 1}
        self.marker_count = 1
        self.snapshot = SNAPSHOT
        self.timestamp = TIME
        self.fail_query = None

    @contextmanager
    def transaction(self):
        assert self.info.transaction_status.name == "IDLE"
        self.info.transaction_status.name = "INTRANS"
        self.events.append("begin")
        try:
            yield
        except Exception:
            self.events.append("rollback")
            raise
        else:
            self.events.append("commit")
        finally:
            self.info.transaction_status.name = "IDLE"

    def execute(self, query, params=()):
        assert self.info.transaction_status.name == "INTRANS"
        self.queries.append((query, params))
        if self.fail_query and self.fail_query in query:
            raise OSError("private diagnostic: do not expose")
        if query.startswith("SET TRANSACTION"):
            assert len(self.queries) == 1
            rows = []
        elif query.startswith("SET LOCAL"):
            rows = []
        elif query.startswith("SELECT pg_export_snapshot()"):
            rows = [(self.snapshot, self.timestamp)]
        elif '"alembic_version"' in query:
            rows = self.revisions
        elif "JOIN" in query:
            rows = [(self.marker_count,)]
        elif "COUNT(*)" in query:
            table = next(name for name in self.counts if f'"{name}"' in query)
            rows = [(self.counts[table],)]
        else:
            raise AssertionError("query outside allowlist")
        return SimpleNamespace(fetchall=lambda: rows)


def _runner(connection, defect=None):
    def run(args):
        assert connection.info.transaction_status.name == "INTRANS"
        assert connection.events == ["begin"]
        assert args == ("--format=custom", f"--snapshot={SNAPSHOT}", f"--schema={SCHEMA}")
        connection.events.append("dump")
        actual = ["pg_dump", *args]
        if defect == "wrong_snapshot":
            actual[2] = "--snapshot=wrong"
        elif defect == "extra_snapshot":
            actual.append("--snapshot=other")
        elif defect == "extra_schema":
            actual.append("--schema=other")
        elif defect == "duplicate_format":
            actual.append("--format=plain")
        elif defect == "closed_transaction":
            connection.info.transaction_status.name = "IDLE"
        elif defect == "runner_failure":
            raise RuntimeError("private diagnostic: do not expose")
        return CompletedProcess(actual, 1 if defect == "nonzero" else 0)
    return run


def test_snapshot_bound_to_dump_while_transaction_open(builder):
    connection = FakeConnection()
    evidence, digest = builder(connection, schema=SCHEMA, expected_schema_revision=REVISION,
                               dump_runner=_runner(connection))
    assert connection.events == ["begin", "dump", "commit"]
    assert connection.queries[0][0] == "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"
    assert connection.queries[1][0].startswith("SET LOCAL statement_timeout")
    assert evidence == {
        "version": 1, "schema_revision": REVISION, "table_counts": connection.counts,
        "synthetic_marker_sha256": hashlib.sha256(
            b'{"fixture":"pg-support-marker-v1","matched":1}'
        ).hexdigest(),
        "snapshot_started_at": "2026-12-26T09:00:00+00:00",
    }
    encoded = json.dumps(evidence, sort_keys=True, separators=(",", ":")).encode()
    assert digest == hashlib.sha256(encoded).hexdigest()
    assert SNAPSHOT not in encoded.decode() and "pg-user" not in encoded.decode()
    assert "pg-ticket" not in encoded.decode()


@pytest.mark.parametrize("defect", [
    "wrong_snapshot", "extra_snapshot", "extra_schema", "duplicate_format", "nonzero",
    "closed_transaction", "runner_failure", "unknown_revision", "wrong_revision",
    "no_revision", "duplicate_revision", "marker_missing", "bad_counts", "bad_timestamp",
    "bad_snapshot", "query_failure",
])
def test_failure_never_returns_evidence(builder, defect):
    connection = FakeConnection()
    runner_defect = defect
    if defect == "unknown_revision":
        connection.revisions = [("unknown",)]
    elif defect == "wrong_revision":
        connection.revisions = [("different",)]
    elif defect == "no_revision":
        connection.revisions = []
    elif defect == "duplicate_revision":
        connection.revisions = [(REVISION,), (REVISION,)]
    elif defect == "marker_missing":
        connection.marker_count = 0
    elif defect == "bad_counts":
        connection.counts["users"] = True
    elif defect == "bad_timestamp":
        connection.timestamp = TIME.replace(tzinfo=None)
    elif defect == "bad_snapshot":
        connection.snapshot = "unsafe token"
    elif defect == "query_failure":
        connection.fail_query = '"organizations"'
    with pytest.raises(RuntimeError, match="PostgreSQL source snapshot evidence failed") as error:
        builder(connection, schema=SCHEMA, expected_schema_revision=REVISION,
                dump_runner=_runner(connection, runner_defect))
    assert "private diagnostic" not in str(error.value)
    assert connection.events[-1] == "rollback"


@pytest.mark.parametrize("defect", ["runtime", "remote", "database", "schema", "not_idle",
                                    "autocommit", "expected_unknown"])
def test_fixture_guard_prevents_queries(builder, monkeypatch, defect):
    connection = FakeConnection()
    schema, revision = SCHEMA, REVISION
    if defect == "runtime":
        monkeypatch.setenv("BOOKER_RUNTIME_ENV", "production")
    elif defect == "remote":
        connection.info.host = "not-loopback"
    elif defect == "database":
        connection.info.dbname = "booker"
    elif defect == "schema":
        schema = "public"
    elif defect == "not_idle":
        connection.info.transaction_status.name = "INTRANS"
    elif defect == "autocommit":
        connection.autocommit = False
    elif defect == "expected_unknown":
        revision = "unknown"
    with pytest.raises(RuntimeError):
        builder(connection, schema=schema, expected_schema_revision=revision,
                dump_runner=_runner(connection))
    assert not connection.queries and not connection.events


def test_builder_digest_is_accepted_by_sealed_pg_input_validator(builder, tmp_path, monkeypatch):
    # Synthetic archive fixture only. No backup script, DB, or pg_dump process.
    import backup_contract
    import backup_crypto
    import backup_support
    import pg_restore_input

    monkeypatch.setenv("BOOKER_BACKUP_FORMAT", "sealed")
    monkeypatch.delenv("BOOKER_BACKUP_DIR", raising=False)
    monkeypatch.delenv("BOOKER_UPLOAD_DIR", raising=False)
    connection = FakeConnection()
    connection.timestamp = datetime.now(timezone.utc) - timedelta(seconds=1)
    verification, digest = builder(connection, schema=SCHEMA, expected_schema_revision=REVISION,
                                   dump_runner=_runner(connection))
    source = tmp_path / "source"
    source.mkdir(mode=0o700)
    (source / "booker.dump").write_bytes(b"PGDMPfake-fixture-only")
    (source / "uploads").mkdir()
    (source / "uploads" / "sample").write_bytes(b"synthetic upload")
    backup_support.write_manifest(source)
    manifest_path = source / "backup-manifest.json"
    manifest = json.loads(manifest_path.read_text())
    manifest.update(schema_revision=REVISION, postgresql_verification=verification)
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    plain = tmp_path / "archive.tar.gz"
    with tarfile.open(plain, "w:gz") as tar:
        for path in sorted(source.iterdir()):
            tar.add(path, arcname=path.name)
    backups = tmp_path / "backups"
    backups.mkdir(mode=0o700)
    key = tmp_path / "key"
    key.write_bytes(os.urandom(32))
    key.chmod(0o600)
    archive = backups / "booker-pg-snapshot-fixture.bke"
    backup_crypto.seal_archive(plain, key, archive)
    backup_contract.record_backup(backups / ".ops-backup.json", archive, manifest_path)
    sidecar = archive.with_name(archive.name + ".evidence.json")
    marker = json.loads(sidecar.read_text())
    marker["postgresql_verification_sha256"] = digest
    sidecar.write_text(json.dumps(marker), encoding="utf-8")

    target = tmp_path / "validated-input"
    restored_input = pg_restore_input.extract_pg_restore_input(
        archive, sidecar, key, target, expected_environment="test",
        expected_schema_revision=REVISION,
    )
    assert restored_input["postgresql_verification_sha256"] == digest
    assert json.loads((target / "backup-manifest.json").read_text())[
        "postgresql_verification"
    ] == verification
