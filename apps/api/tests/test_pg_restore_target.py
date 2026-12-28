"""Synthetic disposable target controller tests: no PostgreSQL or subprocess calls."""

import hashlib
import importlib
import json
from dataclasses import replace
from pathlib import Path
from subprocess import CompletedProcess, TimeoutExpired

import pytest

INFRA = Path(__file__).resolve().parents[3] / "infra"
SOURCE_SYSTEM = "1234567890123456789"


@pytest.fixture
def target_module(monkeypatch):
    monkeypatch.syspath_prepend(str(INFRA))
    monkeypatch.setenv("BOOKER_RUNTIME_ENV", "test")
    monkeypatch.delenv("BOOKER_DATABASE_URL", raising=False)
    monkeypatch.delenv("TEST_POSTGRES_DSN", raising=False)
    monkeypatch.delenv("BOOKER_UPLOAD_DIR", raising=False)
    return importlib.import_module("pg_restore_target")


class FakeRunner:
    def __init__(self, module, defect=None):
        self.module = module
        self.defect = defect
        self.calls = []
        self.probes = 0

    def start(self, spec):
        self.calls.append("start")
        self.spec = spec
        assert spec.root.is_dir() and spec.data_directory.is_dir() and spec.socket_directory.is_dir()
        assert spec.root.stat().st_mode & 0o777 == 0o700
        assert not list(spec.data_directory.iterdir()) and not list(spec.socket_directory.iterdir())
        self.identity = self.module.TargetIdentity(
            run_id=spec.run_id, data_directory=spec.data_directory, socket_directory=spec.socket_directory,
            database_name=spec.database_name, database_oid=12345, port=spec.port,
            username=spec.username, system_identifier="9876543210987654321",
            listen_addresses="", inet_server_addr=None, server_version="16.16", database_empty=True,
        )
        mutations = {
            "wrong_run": {"run_id": "wrong"},
            "wrong_data_dir": {"data_directory": spec.root},
            "wrong_socket_dir": {"socket_directory": spec.root},
            "wrong_database": {"database_name": "booker_test"},
            "bad_oid": {"database_oid": 0},
            "source_cluster": {"system_identifier": SOURCE_SYSTEM},
            "tcp_enabled": {"listen_addresses": "*"},
            "not_empty": {"database_empty": False},
        }
        if self.defect in mutations:
            self.identity = replace(self.identity, **mutations[self.defect])
        if self.defect == "start_failure":
            raise RuntimeError("private diagnostic")
        return self.identity

    def probe(self, spec):
        assert spec == self.spec
        self.calls.append("probe")
        self.probes += 1
        if self.defect == "wrong_probe" and self.probes >= 2:
            return replace(self.identity, database_oid=987)
        if self.defect == "post_probe" and "restore" in self.calls:
            return replace(self.identity, system_identifier=SOURCE_SYSTEM)
        return self.identity

    def restore(self, spec, argv, *, env, timeout):
        assert spec == self.spec
        self.calls.append("restore")
        self.argv = argv
        assert env["HOME"] == str(spec.root)
        assert not any(name.startswith("PG") or name == "BOOKER_DATABASE_URL" for name in env)
        assert 0 < timeout <= 120
        if self.defect == "timeout":
            raise TimeoutExpired(argv, timeout)
        self.identity = replace(self.identity, database_empty=self.defect == "still_empty")
        actual = argv if self.defect != "wrong_argv" else (*argv, "--clean")
        return self.module.RestoreReceipt(
            CompletedProcess(actual, 1 if self.defect == "nonzero" else 0), "16.16",
        )

    def stop(self, spec, expected_identity):
        assert spec == self.spec
        assert expected_identity == self.identity
        self.calls.append("stop")
        return self.defect != "stop_failure"


def _dump(tmp_path):
    parent = tmp_path / "input"
    parent.mkdir(mode=0o700)
    dump = parent / "booker.dump"
    dump.write_bytes(b"PGDMPfake-not-an-actual-dump")
    dump.chmod(0o600)
    return dump


def test_owned_empty_target_restore_and_cleanup(tmp_path, target_module):
    dump = _dump(tmp_path)
    original = dump.read_bytes()
    runner = FakeRunner(target_module)
    with target_module.disposable_pg_target(tmp_path, runner,
                                            expected_source_system_identifier=SOURCE_SYSTEM) as target:
        spec = target.spec
        assert spec.root.parent == tmp_path
        assert target.assert_identity().database_empty is True
        proof = target.restore(dump)
        assert proof["restore"] is True and proof["isolation"] is True
        identity_fields = {
            "run_id": spec.run_id, "database_name": spec.database_name,
            "system_identifier": runner.identity.system_identifier,
            "data_directory": str(spec.data_directory), "socket_directory": str(spec.socket_directory),
        }
        expected_digest = hashlib.sha256(
            json.dumps(identity_fields, sort_keys=True, separators=(",", ":")).encode()
        ).hexdigest()
        assert proof["target_identity_sha256"] == target.target_identity_sha256 == expected_digest
        with pytest.raises(AttributeError):
            target.spec = replace(spec, database_name="booker_test")
        assert proof["run_id"] == spec.run_id
        assert proof["server_version"] == proof["client_version"] == "16.16"
        assert not target.cleanup_verified
        assert target.assert_identity().database_empty is False
        assert spec.socket_directory.as_posix() not in json.dumps(proof)
        assert runner.argv == (
            "pg_restore", "--exit-on-error", "--single-transaction", "--no-owner", "--no-acl",
            f"--host={spec.socket_directory}", f"--port={spec.port}", f"--username={spec.username}",
            f"--dbname={spec.database_name}", "--", str(dump),
        )
        assert "--clean" not in runner.argv and "--create" not in runner.argv
        with pytest.raises(RuntimeError):
            target.restore(dump)
    assert target.cleanup_verified and not spec.root.exists()
    assert runner.calls.count("restore") == runner.calls.count("stop") == 1
    assert dump.read_bytes() == original
    with pytest.raises(RuntimeError):
        target.assert_identity()


@pytest.mark.parametrize("defect", ["runtime", "pg_env", "source_env", "test_dsn", "symlink_parent"])
def test_guard_rejects_source_environment_or_unsafe_root(tmp_path, target_module,
                                                         monkeypatch, defect):
    runner = FakeRunner(target_module)
    parent = tmp_path
    if defect == "runtime":
        monkeypatch.setenv("BOOKER_RUNTIME_ENV", "production")
    elif defect == "pg_env":
        monkeypatch.setenv("PGHOST", "source")
    elif defect == "source_env":
        monkeypatch.setenv("BOOKER_DATABASE_URL", "source-db")
    elif defect == "test_dsn":
        monkeypatch.setenv("TEST_POSTGRES_DSN", "source")
    elif defect == "symlink_parent":
        link = tmp_path / "link"
        link.symlink_to(tmp_path, target_is_directory=True)
        parent = link
    with pytest.raises(RuntimeError), target_module.disposable_pg_target(parent, runner):
        pytest.fail("unsafe target capability created")
    assert runner.calls == []


@pytest.mark.parametrize("defect", [
    "wrong_run", "wrong_data_dir", "wrong_socket_dir", "wrong_database", "bad_oid",
    "source_cluster", "tcp_enabled", "not_empty", "start_failure",
])
def test_unproven_start_does_not_restore_or_stop(tmp_path, target_module, defect):
    runner = FakeRunner(target_module, defect)
    with pytest.raises(RuntimeError), target_module.disposable_pg_target(
        tmp_path, runner, expected_source_system_identifier=SOURCE_SYSTEM,
    ):
        pytest.fail("unproven capability created")
    assert runner.calls == ["start"]
    # Unknown target is deliberately not removed.
    assert runner.spec.root.exists()


@pytest.mark.parametrize("defect", ["wrong_probe", "post_probe", "timeout",
                                    "nonzero", "wrong_argv", "still_empty", "stop_failure"])
def test_restore_or_cleanup_failure_never_finishes_successfully(tmp_path, target_module, defect):
    dump = _dump(tmp_path)
    runner = FakeRunner(target_module, defect)
    with pytest.raises(RuntimeError), target_module.disposable_pg_target(
        tmp_path, runner, expected_source_system_identifier=SOURCE_SYSTEM,
    ) as target:
        target.restore(dump)
    if defect in {"wrong_probe", "post_probe"}:
        assert not target.cleanup_verified
        assert "stop" not in runner.calls
        assert runner.spec.root.exists()
    elif defect == "stop_failure":
        assert not target.cleanup_verified
        assert "stop" in runner.calls
        assert runner.spec.root.exists()
    else:
        assert target.cleanup_verified
        assert "stop" in runner.calls
        assert not runner.spec.root.exists()


@pytest.mark.parametrize("defect", ["symlink", "header", "mode", "source_storage"])
def test_invalid_dump_never_runs_restore(tmp_path, target_module, monkeypatch, defect):
    dump = _dump(tmp_path)
    runner = FakeRunner(target_module)
    if defect == "symlink":
        real = dump.with_name("real")
        dump.rename(real)
        dump.symlink_to(real)
    elif defect == "header":
        dump.write_bytes(b"unverified")
    elif defect == "mode":
        dump.chmod(0o644)
    elif defect == "source_storage":
        monkeypatch.setenv("BOOKER_UPLOAD_DIR", str(dump.parent))
    with pytest.raises(RuntimeError), target_module.disposable_pg_target(tmp_path, runner) as target:
        target.restore(dump)
    assert "restore" not in runner.calls
    assert dump.exists()


def test_changed_directory_identity_never_stops_or_deletes_unknown_target(tmp_path, target_module):
    runner = FakeRunner(target_module)
    untouched = tmp_path / "untouched"
    untouched.mkdir(mode=0o700)
    sentinel = untouched / "sentinel"
    sentinel.write_text("unchanged")
    with pytest.raises(RuntimeError), target_module.disposable_pg_target(tmp_path, runner) as target:
        target.spec.socket_directory.rmdir()
        target.spec.socket_directory.symlink_to(untouched, target_is_directory=True)
        target.assert_identity()
    assert "stop" not in runner.calls and "restore" not in runner.calls
    assert target.spec.root.exists()
    assert sentinel.read_text() == "unchanged"


def test_source_environment_added_mid_context_never_reaches_runner(tmp_path, target_module,
                                                                 monkeypatch):
    dump = _dump(tmp_path)
    runner = FakeRunner(target_module)
    with pytest.raises(RuntimeError), target_module.disposable_pg_target(tmp_path, runner) as target:
        initial_calls = list(runner.calls)
        monkeypatch.setenv("PGSERVICE", "source")
        target.restore(dump)
    assert runner.calls == initial_calls
    assert not target.cleanup_verified
    assert target.spec.root.exists()
