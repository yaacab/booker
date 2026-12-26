"""Controller-owned synthetic private PostgreSQL target capability (no PG I/O).

Only the injected trusted harness may start/probe/restore/stop a disposable
cluster. This module never executes PostgreSQL programs, receives a DSN, opens
a database connection or publishes an operational restore marker.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import stat
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, fields
from pathlib import Path
from subprocess import CompletedProcess
from typing import Protocol
from uuid import uuid4

_VERSION = re.compile(r"[A-Za-z0-9][A-Za-z0-9 .()+_-]{0,80}")
_RESTORE_TIMEOUT = 120
_STORAGE_ENV = ("BOOKER_BACKUP_DIR", "BOOKER_UPLOAD_DIR")


@dataclass(frozen=True)
class TargetSpec:
    run_id: str
    root: Path
    database_name: str
    data_directory: Path
    socket_directory: Path
    port: int = 5432
    username: str = "booker_restore"


@dataclass(frozen=True)
class TargetIdentity:
    run_id: str
    database_name: str
    system_identifier: str
    data_directory: Path
    socket_directory: Path
    database_oid: int
    port: int
    username: str
    listen_addresses: str
    inet_server_addr: str | None
    server_version: str
    database_empty: bool


@dataclass(frozen=True)
class RestoreReceipt:
    process: CompletedProcess
    client_version: str


class TargetRunner(Protocol):
    """Trusted harness contract: actual identity observations, not guessed values.

    start initializes only spec.data_directory and starts a fresh cluster with
    no TCP listeners, one private socket of platform-valid length, fresh
    non-superuser DB owner and an
    empty database. It may not read source credentials or reuse a service. probe
    reads actual identity and emptiness through that private socket; stop must
    verify expected_identity and stop only the controller-owned process.
    restore executes the supplied exact argv, isolated env and bounded timeout,
    returns the actual receipt, and must not infer or add arguments.
    Fake implementations are not proof of actual PG restoration.
    """

    def start(self, spec: TargetSpec) -> TargetIdentity: ...

    def probe(self, spec: TargetSpec) -> TargetIdentity: ...

    def restore(
        self, spec: TargetSpec, argv: tuple[str, ...], *, env: dict[str, str], timeout: int,
    ) -> RestoreReceipt: ...

    def stop(self, spec: TargetSpec, expected_identity: TargetIdentity) -> bool: ...


def _require(condition, message: str) -> None:
    if not condition:
        raise ValueError(message)


def _environment_guard() -> None:
    _require(os.environ.get("BOOKER_RUNTIME_ENV") == "test", "synthetic test runtime required")
    _require(not any(name.startswith("PG") or name in {"BOOKER_DATABASE_URL", "TEST_POSTGRES_DSN"}
                     for name in os.environ), "source-derived database environment rejected")


def _outside_storage(path: Path) -> None:
    for variable in _STORAGE_ENV:
        if configured := os.environ.get(variable):
            root = Path(configured).resolve()
            _require(path != root and root not in path.parents, "target/input overlaps source storage")


def _private_directory(path: Path) -> tuple[int, int]:
    _require(path.is_absolute() and path.resolve(strict=True) == path
             and Path("/tmp").resolve() in path.parents, "expected canonical private /tmp child")
    metadata = path.lstat()
    _require(stat.S_ISDIR(metadata.st_mode) and metadata.st_uid == os.geteuid()
             and not metadata.st_mode & 0o077, "expected private owned directory")
    _outside_storage(path)
    return metadata.st_dev, metadata.st_ino


def _system_identifier(value: str) -> bool:
    return (
        isinstance(value, str) and 1 <= len(value) <= 20 and value.isascii()
        and value.isdecimal() and not value.startswith("0") and int(value) < 2**64
    )


def target_identity_digest(identity: TargetIdentity) -> str:
    """Canonical five-field identity shared with the independent postcondition reader."""
    payload = {
        "run_id": identity.run_id,
        "database_name": identity.database_name,
        "system_identifier": identity.system_identifier,
        "data_directory": str(identity.data_directory),
        "socket_directory": str(identity.socket_directory),
    }
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def _validate_identity(spec: TargetSpec, identity: TargetIdentity, source_system: str | None) -> None:
    _require(isinstance(identity, TargetIdentity)
             and identity.run_id == spec.run_id
             and identity.data_directory == spec.data_directory
             and identity.socket_directory == spec.socket_directory
             and identity.database_name == spec.database_name
             and type(identity.port) is int and identity.port == spec.port
             and identity.username == spec.username, "unexpected target identity")
    _require(_system_identifier(identity.system_identifier)
             and identity.system_identifier != source_system
             and type(identity.database_oid) is int and 0 < identity.database_oid < 2**32,
             "target cluster or database is not isolated")
    _require(identity.listen_addresses == "" and identity.inet_server_addr is None
             and _VERSION.fullmatch(identity.server_version)
             and type(identity.database_empty) is bool, "target socket or metadata mismatch")


def _stable_identity(identity: TargetIdentity) -> tuple:
    return tuple(getattr(identity, field.name) for field in fields(identity)
                 if field.name != "database_empty")


def _validate_dump(dump: Path, spec: TargetSpec) -> None:
    _require(dump.name == "booker.dump" and dump.is_absolute()
             and dump.resolve(strict=True) == dump
             and spec.root not in dump.parents, "expected separate canonical verified input")
    _private_directory(dump.parent)
    _outside_storage(dump)
    descriptor = os.open(dump, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, "rb") as source:
        metadata = os.fstat(source.fileno())
        _require(stat.S_ISREG(metadata.st_mode) and metadata.st_uid == os.geteuid()
                 and not metadata.st_mode & 0o077, "expected private regular dump input")
        _require(source.read(5) == b"PGDMP", "invalid custom dump header")


class _DisposableTarget:
    """Live one-use capability; safe restore proof is distinct from verified cleanup."""

    def __init__(
        self, spec: TargetSpec, runner: TargetRunner, initial: TargetIdentity,
        directory_ids: dict[Path, tuple[int, int]], source_system: str | None,
    ):
        self._spec = spec
        self._runner = runner
        self._initial = initial
        self._directory_ids = directory_ids
        self._source_system = source_system
        self._attempted = False
        self._closed = False
        self._cleanup_verified = False
        _validate_identity(spec, initial, source_system)
        _require(initial.database_empty is True, "target was not newly empty")

    @property
    def spec(self) -> TargetSpec:
        return self._spec

    @property
    def target_identity_sha256(self) -> str:
        return target_identity_digest(self._initial)

    @property
    def cleanup_verified(self) -> bool:
        return self._cleanup_verified

    def _assert_directories(self) -> None:
        for path, expected in self._directory_ids.items():
            _require(_private_directory(path) == expected, "owned target directory identity changed")

    def _observe(self) -> TargetIdentity:
        _require(not self._closed, "target capability is closed")
        _environment_guard()
        self._assert_directories()
        identity = self._runner.probe(self.spec)
        _validate_identity(self.spec, identity, self._source_system)
        _require(_stable_identity(identity) == _stable_identity(self._initial),
                 "target identity changed")
        return identity

    def assert_identity(self) -> TargetIdentity:
        """Return observed immutable identity for trusted read-only postconditions."""
        try:
            return self._observe()
        except Exception:  # noqa: BLE001 - redacted fail-closed capability boundary
            raise RuntimeError("PostgreSQL target identity verification failed") from None

    def restore(self, dump_path: Path) -> dict:
        """One restore attempt, exact argv/receipt, no successful operational marker.

        Returned proof is incomplete until independent postconditions and
        cleanup_verified are true. Caller must discard proof on context failure.
        """
        try:
            _require(not self._attempted and not self._closed, "restore capability not available")
            self._attempted = True
            _environment_guard()
            _validate_dump(dump_path, self.spec)
            _require(self._observe().database_empty is True, "target is not empty")
            spec = self.spec
            argv = (
                "pg_restore", "--exit-on-error", "--single-transaction", "--no-owner", "--no-acl",
                f"--host={spec.socket_directory}", f"--port={spec.port}",
                f"--username={spec.username}", f"--dbname={spec.database_name}",
                "--", str(dump_path),
            )
            # No caller env or source profile is inherited by the trusted runner.
            env = {"HOME": str(spec.root), "PATH": "/usr/bin:/bin", "LANG": "C.UTF-8",
                   "LC_ALL": "C.UTF-8"}
            receipt = self._runner.restore(spec, argv, env=env, timeout=_RESTORE_TIMEOUT)
            _require(isinstance(receipt, RestoreReceipt)
                     and isinstance(receipt.process.args, (tuple, list))
                     and tuple(receipt.process.args) == argv
                     and type(receipt.process.returncode) is int
                     and receipt.process.returncode == 0
                     and _VERSION.fullmatch(receipt.client_version),
                     "restore runner receipt failed")
            after = self._observe()
            _require(after.database_empty is False, "restore did not populate target")
            return {
                "run_id": spec.run_id, "target_identity_sha256": self.target_identity_sha256,
                "client_version": receipt.client_version, "server_version": after.server_version,
                "restore": True, "isolation": True,
            }
        except Exception:  # noqa: BLE001 - redacted fail-closed receipt boundary
            raise RuntimeError("PostgreSQL target restore failed") from None

    def _finish(self) -> None:
        try:
            identity = self._observe()
            _environment_guard()
            _require(self._runner.stop(self.spec, identity) is True, "owned target stop failed")
            self._assert_directories()
            shutil.rmtree(self.spec.root)
            self._cleanup_verified = True
        finally:
            self._closed = True


@contextmanager
def disposable_pg_target(
    parent: Path, runner: TargetRunner, *, expected_source_system_identifier: str | None = None,
) -> Iterator[_DisposableTarget]:
    """Create one owned target and yield a private capability in a test-only context.

    Parent must be a private canonical /tmp child outside source storage. The
    runner is trusted to prove and operate only the fresh initialized cluster;
    no source connection/DSN or loopback fallback is accepted. If start/identity
    cannot be proved, do not stop an uncertain process or delete its paths.
    Cleanup is a separate verified postcondition, true only after verified
    teardown. Any exception (including a failed body with successful teardown)
    invalidates the overall drill success.
    """
    try:
        _environment_guard()
        parent_id = _private_directory(parent)
        _require(expected_source_system_identifier is None
                 or _system_identifier(expected_source_system_identifier),
                 "invalid expected source identifier")
        run_id = uuid4().hex
        root = Path(tempfile.mkdtemp(prefix=f"pg-restore-{run_id}-", dir=parent))
        spec = TargetSpec(
            run_id, root, f"booker_restore_test_{run_id}", root / "data", root / "socket",
        )
        spec.data_directory.mkdir(mode=0o700)
        spec.socket_directory.mkdir(mode=0o700)
        directory_ids = {parent: parent_id, **{
            path: _private_directory(path)
            for path in (root, spec.data_directory, spec.socket_directory)
        }}
        initial = runner.start(spec)
        target = _DisposableTarget(spec, runner, initial, directory_ids,
                                   expected_source_system_identifier)
        _require(target._observe().database_empty is True, "target is not empty")
        try:
            yield target
        finally:
            target._finish()
    except Exception:  # noqa: BLE001 - redact private paths, source env and tool diagnostics
        raise RuntimeError("PostgreSQL disposable target verification failed") from None
