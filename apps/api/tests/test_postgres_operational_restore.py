"""GitHub-only sealed synthetic restore drill. All evidence lives in private test storage."""

import json
import os
import re
import subprocess
import tarfile
import tempfile
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

import psycopg
import pytest
from alembic.script import ScriptDirectory
from psycopg import sql

from alembic import command
from booker_api.config import settings
from booker_api.ops_monitor import evidence_snapshot
from tests.postgres_harness import isolated_postgres_schema, validate_test_postgres_dsn
from tests.test_postgres_backup_restore_roundtrip import _snapshot
from tests.test_postgres_integration import _seed_existing_support

pytestmark = pytest.mark.postgres_integration
BIN = Path("/usr/lib/postgresql/16/bin")
CLEAN = {"PATH": "/usr/bin:/bin", "LC_ALL": "C.UTF-8"}


def _tool(name, *args):
    return (
        subprocess.run(
            [str(BIN / name), *args],
            env=CLEAN,
            check=True,
            timeout=60,
            stderr=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
        )
        .stdout.decode()
        .strip()
    )


def _connect(spec, *, admin=False):
    return psycopg.connect(
        host=str(spec.socket_directory),
        port=spec.port,
        dbname=spec.database_name,
        user="fixture_admin" if admin else spec.username,
        autocommit=True,
        connect_timeout=5,
    )


class PrivateCluster:
    @contextmanager
    def owned(self):
        self.running = None
        try:
            yield self
        finally:
            # Bootstrap may fail before the identity capability is issued.
            if self.running is not None and self.running.poll() is None:
                self.running.terminate()
                self.running.wait(timeout=30)

    def start(self, spec):
        _tool(
            "initdb",
            "-D",
            spec.data_directory,
            "-U",
            "fixture_admin",
            "--auth-local=trust",
            "--auth-host=reject",
            "--encoding=UTF8",
        )
        with (spec.data_directory / "postgresql.conf").open("a") as out:
            out.write(
                f"\nlisten_addresses = ''\nunix_socket_directories = '{spec.socket_directory}'\n"
            )
        with (spec.root / "server.log").open("xb") as log:
            self.running = subprocess.Popen(
                [str(BIN / "postgres"), "-D", str(spec.data_directory)],
                env=CLEAN,
                stdout=log,
                stderr=subprocess.STDOUT,
            )
        deadline = time.monotonic() + 30
        while self.running.poll() is None and time.monotonic() < deadline:
            try:
                _tool(
                    "pg_isready",
                    "-h",
                    spec.socket_directory,
                    "-p",
                    str(spec.port),
                    "-U",
                    "fixture_admin",
                    "-d",
                    "postgres",
                    "-t",
                    "1",
                )
                break
            except subprocess.CalledProcessError:
                time.sleep(0.2)
        else:
            raise RuntimeError("Private PostgreSQL startup failed")
        self.check_pid(spec)
        with psycopg.connect(
            host=str(spec.socket_directory),
            port=spec.port,
            dbname="postgres",
            user="fixture_admin",
            autocommit=True,
        ) as db:
            db.execute("CREATE ROLE booker_restore LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE")
            db.execute(
                sql.SQL("CREATE DATABASE {} OWNER booker_restore").format(
                    sql.Identifier(spec.database_name)
                )
            )
        with _connect(spec, admin=True) as db:
            db.execute("GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO booker_restore")
            db.execute("GRANT pg_read_all_settings TO booker_restore")
        return self.probe(spec)

    def check_pid(self, spec):
        assert self.running.poll() is None
        assert (
            int((spec.data_directory / "postmaster.pid").read_text().splitlines()[0])
            == self.running.pid
        )

    def probe(self, spec):
        from pg_restore_target import TargetIdentity

        self.check_pid(spec)

        with _connect(spec) as db:
            row = db.execute("""
                SELECT current_database(), (pg_control_system()).system_identifier::text,
                       current_setting('data_directory'), current_setting('unix_socket_directories'),
                       oid::bigint, current_setting('port')::int, current_user,
                       current_setting('listen_addresses'), inet_server_addr()::text,
                       current_setting('server_version'),
                       NOT EXISTS (SELECT FROM pg_namespace WHERE nspname !~ '^pg_'
                                   AND nspname NOT IN ('public','information_schema'))
                FROM pg_database WHERE datname=current_database()
            """).fetchone()
            assert db.execute("SHOW is_superuser").fetchone() == ("off",)
        return TargetIdentity(spec.run_id, row[0], row[1], Path(row[2]), Path(row[3]), *row[4:])

    def restore(self, spec, argv, *, env, timeout):
        from pg_restore_target import RestoreReceipt

        binary = BIN / "pg_restore"
        version = _tool("pg_restore", "--version")
        assert version.startswith("pg_restore (PostgreSQL) 16.")
        receipt = subprocess.run(
            argv, executable=str(binary), env=env, timeout=timeout, capture_output=True, check=True
        )
        return RestoreReceipt(receipt, version)

    def stop(self, spec, expected_identity):
        if self.probe(spec) != expected_identity:
            return False
        _tool("pg_ctl", "-D", spec.data_directory, "-m", "fast", "-w", "stop")
        exit_code = self.running.wait(timeout=20)
        assert exit_code == 0
        return (
            not (spec.data_directory / "postmaster.pid").exists()
            and not (spec.socket_directory / f".s.PGSQL.{spec.port}").exists()
        )


def _backup(root, connection, schema, revision, source_env):
    import backup_contract
    import backup_crypto
    import backup_support
    from pg_snapshot_evidence import collect_pg_snapshot_evidence

    source = root / "source"
    source.mkdir(mode=0o700)
    dump = source / "booker.dump"

    def runner(args):
        with dump.open("xb") as output:
            return subprocess.run(
                (str(BIN / "pg_dump"), *args),
                env=source_env,
                stdout=output,
                stderr=subprocess.DEVNULL,
                timeout=90,
                check=True,
            )

    verification, digest = collect_pg_snapshot_evidence(
        connection,
        schema=schema,
        expected_schema_revision=revision,
        dump_runner=runner,
    )
    (source / "uploads").mkdir()
    (source / "uploads" / "sample").write_bytes(b"synthetic upload")
    backup_support.write_manifest(source)
    manifest_path = source / "backup-manifest.json"
    manifest = json.loads(manifest_path.read_text())
    manifest.update(schema_revision=revision, postgresql_verification=verification)
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    plain = root / "archive.tar.gz"
    with tarfile.open(plain, "w:gz") as tar:
        for path in sorted(source.iterdir()):
            tar.add(path, arcname=path.name)
    backups = root / "backups"
    backups.mkdir(mode=0o700)
    key = root / "key"
    key.write_bytes(os.urandom(32))
    key.chmod(0o600)
    archive = backups / "booker-pg-ci.bke"
    backup_crypto.seal_archive(plain, key, archive)
    backup_contract.record_backup(backups / ".ops-backup.json", archive, manifest_path)
    sidecar = archive.with_name(archive.name + ".evidence.json")
    marker = json.loads(sidecar.read_text())
    marker["postgresql_verification_sha256"] = digest
    sidecar.write_text(json.dumps(marker), encoding="utf-8")
    (backups / ".ops-backup.json").write_bytes(sidecar.read_bytes())
    return archive, sidecar, key


def _restore(root, schema, revision, source_system, archive, sidecar, key):
    import backup_contract
    from pg_restore_evidence import build_pg_restore_evidence
    from pg_restore_input import extract_pg_restore_input
    from pg_restore_postconditions import verify_pg_restore_postconditions
    from pg_restore_target import disposable_pg_target

    started = datetime.now(timezone.utc)
    clock = time.monotonic()
    sidecar_digest = backup_contract.sha256(sidecar)
    result = root / "validated-input"
    selected = extract_pg_restore_input(
        archive,
        sidecar,
        key,
        result,
        expected_environment="test",
        expected_schema_revision=revision,
    )
    dump = result / "booker.dump"
    toc = _tool("pg_restore", "--list", dump)
    assert schema in toc and "support_tickets" in toc
    with (
        PrivateCluster().owned() as runner,
        disposable_pg_target(
            root, runner, expected_source_system_identifier=source_system
        ) as target,
    ):
        proof = target.restore(dump)
        identity = target.assert_identity()
        with _connect(target.spec) as db:
            observed = verify_pg_restore_postconditions(
                db,
                schema=schema,
                expected_target=identity,
                expected_target_identity_sha256=target.target_identity_sha256,
                result_dir=result,
                selected_backup=selected,
            )
        assert observed.pop("target_identity_sha256") == proof["target_identity_sha256"]
    assert target.cleanup_verified and not identity.data_directory.parent.exists()
    verification = {
        "kind": "postgresql_operational_v1",
        "candidate_sha": os.environ["GITHUB_SHA"],
        "binding": True,
        "aead": True,
        "extract": True,
        **proof,
        "cleanup": target.cleanup_verified,
    }
    for field in ("schema", "marker", "constraints", "uploads", "isolation"):
        verification[field] = observed.pop(field)
    return build_pg_restore_evidence(
        archive,
        sidecar,
        selected_backup=selected,
        selected_sidecar_sha256=sidecar_digest,
        expected_environment="test",
        **observed,
        verification=verification,
        started_at=started.isoformat(),
        finished_at=datetime.now(timezone.utc).isoformat(),
        rto_seconds=time.monotonic() - clock,
    )


def test_ci_sealed_postgres_restore(monkeypatch):
    if os.getenv("GITHUB_JOB") != "postgres-integration":
        pytest.skip("Dedicated PostgreSQL Actions job only")
    if os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted":
        pytest.fail("Hosted GitHub Actions runner required")
    if os.geteuid() == 0 or os.getenv("BOOKER_RUNTIME_ENV") != "test":
        pytest.fail("Unprivileged test runner required")
    if not re.fullmatch(r"[0-9a-f]{64}", os.getenv("POSTGRES_SERVICE_CONTAINER_ID", "")):
        pytest.fail("Missing dedicated CI fixture")
    dsn = os.environ["TEST_POSTGRES_DSN"]
    url = validate_test_postgres_dsn(dsn)
    if (url.host, url.port, url.username, url.database, url.password) != (
        "127.0.0.1",
        5432,
        "booker_test",
        "booker_test",
        "ci-only-pass",
    ):
        pytest.fail("Unexpected service fixture")
    if url.query or url.drivername != "postgresql+psycopg":
        pytest.fail("Noncanonical CI target")
    for tool in ("pg_isready", "initdb", "pg_ctl", "postgres", "pg_dump", "pg_restore"):
        assert " 16." in _tool(tool, "--version")
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[3] / "infra"))
    monkeypatch.setenv("BOOKER_BACKUP_FORMAT", "sealed")
    for name in list(os.environ):
        if name.startswith("PG") or name in {"BOOKER_DATABASE_URL", "TEST_POSTGRES_DSN"}:
            monkeypatch.delenv(name)
    import backup_contract

    with tempfile.TemporaryDirectory(dir="/tmp", prefix="l03-") as directory:
        root = Path(directory)
        with isolated_postgres_schema(dsn) as (engine, config, schema):
            command.upgrade(config, "head")
            _seed_existing_support(engine)
            before = _snapshot(engine, schema)
            revision = ScriptDirectory.from_config(config).get_current_head()
            assert before[0] == revision
            profile = {
                "host": url.host,
                "port": url.port,
                "user": url.username,
                "dbname": url.database,
                "password": url.password,
            }
            with psycopg.connect(**profile, autocommit=True) as db:
                source_system, version = db.execute(
                    "SELECT (pg_control_system()).system_identifier::text, current_setting('server_version_num')::int"
                ).fetchone()
                assert 160000 <= version < 170000
                source_env = {
                    **CLEAN,
                    "PGHOST": url.host,
                    "PGPORT": str(url.port),
                    "PGUSER": url.username,
                    "PGDATABASE": url.database,
                    "PGPASSWORD": url.password,
                    "PGCONNECT_TIMEOUT": "5",
                }
                archive, sidecar, key = _backup(root, db, schema, revision, source_env)
            del source_env, profile
            original = {
                p: backup_contract.sha256(p)
                for p in (archive, sidecar, key, root / "source/uploads/sample")
            }
            payload = _restore(root, schema, revision, source_system, archive, sidecar, key)
            assert _snapshot(engine, schema) == before
            with psycopg.connect(
                host=url.host,
                port=url.port,
                user=url.username,
                password=url.password,
                dbname=url.database,
                autocommit=True,
            ) as source:
                assert source.execute(
                    "SELECT (pg_control_system()).system_identifier::text"
                ).fetchone() == (source_system,)
            assert all(backup_contract.sha256(p) == digest for p, digest in original.items())
        assert payload["rpo_seconds"] is None and payload["rpo_status"] == "unknown"
        # Test-private publication only after verified teardown and source checks.
        assert (archive.parent / ".ops-backup.json").read_bytes() == sidecar.read_bytes()
        (archive.parent / ".ops-restore.json").write_text(json.dumps(payload), encoding="utf-8")
        monkeypatch.setattr(settings, "database_url", "postgresql://unused/test")
        snapshot = evidence_snapshot(archive.parent, datetime.now(timezone.utc))
        assert snapshot["backup_binding"] == "ok" and snapshot["restore_status"] == "ok"
        assert snapshot["restore_mismatch"] == 0 and snapshot["backup_not_restored"] == 0
