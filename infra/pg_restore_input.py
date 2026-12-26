"""Authenticated PG restore inputs only: no database connections or PG tools."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import stat
import tarfile
import tempfile
from datetime import datetime
from pathlib import Path, PurePosixPath

import backup_contract
import backup_crypto
import backup_support

_REVISION = re.compile(r"[A-Za-z0-9_]{1,64}")
_COUNT_TABLES = {"users", "organizations", "support_tickets"}
_BINDING_FIELDS = (
    "archive_id", "created_at", "db_engine", "source_environment",
    "encryption", "schema_revision", "attachments",
)


def _require(condition, message: str) -> None:
    if not condition:
        raise ValueError(message)


def _private_directory(path: Path) -> None:
    _require(path.is_absolute() and path.resolve(strict=True) == path,
             "expected absolute canonical directory")
    metadata = path.stat()
    _require(stat.S_ISDIR(metadata.st_mode) and metadata.st_uid == os.geteuid()
             and not metadata.st_mode & 0o077, "expected private owned directory")


def _regular_path(path: Path) -> None:
    _require(path.is_absolute() and path.resolve(strict=True) == path,
             "expected absolute canonical input")
    _require(stat.S_ISREG(path.lstat().st_mode), "expected regular input")


def _copy_regular(source: Path, destination: Path, limit: int) -> None:
    _regular_path(source)
    descriptor = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, "rb") as input_file:
        metadata = os.fstat(input_file.fileno())
        _require(stat.S_ISREG(metadata.st_mode) and metadata.st_size <= limit,
                 "unsafe or oversize input")
        out = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(out, "wb") as output:
            total = 0
            while chunk := input_file.read(1024 * 1024):
                total += len(chunk)
                _require(total <= limit, "oversize input")
                output.write(chunk)
            _require(total == metadata.st_size, "input changed during copy")


def _utc(value: str) -> datetime:
    parsed = datetime.fromisoformat(value)
    _require(parsed.tzinfo is not None and parsed.utcoffset().total_seconds() == 0,
             "expected UTC timestamp")
    return parsed


def _known_revision(value: str) -> bool:
    revisions = value.split(",")
    return (
        all(_REVISION.fullmatch(part) and part.lower() != "unknown" for part in revisions)
        and revisions == sorted(set(revisions))
    )


def _strict_members(archive: tarfile.TarFile) -> list[tarfile.TarInfo]:
    members = backup_support._safe_members(archive)
    names = set()
    for member in members:
        name = member.name.rstrip("/")
        relative = PurePosixPath(name)
        _require(name and name == relative.as_posix() and not relative.is_absolute(),
                 "noncanonical archive path")
        _require(not (member.isfile() and member.name != name), "invalid regular file path")
        _require(
            (name in {"booker.dump", "backup-manifest.json"} and member.isfile())
            or (name == "uploads" and member.isdir())
            or (name.startswith("uploads/") and len(relative.parts) > 1),
            "unexpected PostgreSQL archive member",
        )
        names.add(name)
    _require({"booker.dump", "backup-manifest.json", "uploads"} <= names,
             "missing PostgreSQL archive member")
    return members


def _verify_manifest(archive: tarfile.TarFile, marker: dict,
                     expected_revision: str) -> dict:
    member = archive.getmember("backup-manifest.json")
    with archive.extractfile(member) as manifest_file:
        manifest = json.load(manifest_file)
    _require(type(manifest["version"]) is int and manifest["version"] == 2,
             "expected v2 manifest")
    _require(all(manifest[field] == marker[field] for field in _BINDING_FIELDS),
             "manifest metadata does not match backup evidence")
    _require(manifest["schema_revision"] == expected_revision, "unexpected schema revision")
    _require(all(type(entry["size"]) is int and entry["size"] >= 0
                 and backup_contract.HEX64.fullmatch(entry["sha256"])
                 for entry in manifest["files"]), "invalid manifest file metadata")
    attachments = manifest["attachments"]
    _require(type(attachments["count"]) is int and attachments["count"] >= 0
             and type(attachments["bytes"]) is int and attachments["bytes"] >= 0
             and backup_contract.HEX64.fullmatch(attachments["identity_sha256"]),
             "invalid attachment identity")
    _require(_utc(manifest["created_at"]) <= _utc(marker["at"]), "invalid backup timestamp")
    verification = manifest["postgresql_verification"]
    _require(type(verification["version"]) is int and verification["version"] == 1
             and verification["schema_revision"] == expected_revision,
             "invalid source snapshot revision")
    counts = verification["table_counts"]
    _require(isinstance(counts, dict) and set(counts) == _COUNT_TABLES
             and all(type(value) is int and value >= 0 for value in counts.values()),
             "invalid source snapshot table counts")
    _require(backup_contract.HEX64.fullmatch(verification["synthetic_marker_sha256"]),
             "invalid snapshot marker digest")
    _require(_utc(verification["snapshot_started_at"]) <= _utc(manifest["created_at"]),
             "invalid source snapshot time")
    digest = hashlib.sha256(
        json.dumps(verification, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    _require(digest == marker["postgresql_verification_sha256"],
             "source snapshot digest mismatch")
    with archive.extractfile(member) as manifest_file:
        _require(hashlib.sha256(manifest_file.read()).hexdigest() == marker["manifest_sha256"],
                 "manifest digest mismatch")
    return manifest


def _extract(archive: tarfile.TarFile, members: list[tarfile.TarInfo],
             manifest: dict, target: Path) -> None:
    target.mkdir(mode=0o700)
    try:
        # Never apply tar ownership, mode, or executable bits.
        for member in members:
            destination = target / member.name.rstrip("/")
            if member.isdir():
                destination.mkdir(mode=0o700, parents=True, exist_ok=True)
            else:
                destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                descriptor = os.open(
                    destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600,
                )
                with os.fdopen(descriptor, "wb") as output, archive.extractfile(member) as source:
                    shutil.copyfileobj(source, output, length=1024 * 1024)
        for entry in manifest["files"]:
            restored = target / entry["path"]
            _require(restored.is_file() and restored.stat().st_size == entry["size"]
                     and backup_contract.sha256(restored) == entry["sha256"],
                     "extracted file checksum mismatch")
        with (target / "booker.dump").open("rb") as dump:
            _require(dump.read(5) == b"PGDMP", "invalid custom PostgreSQL dump header")
    except Exception:
        shutil.rmtree(target)
        raise


def extract_pg_restore_input(
    archive: Path, backup_evidence: Path, key_file: Path, target: Path, *,
    expected_environment: str, expected_schema_revision: str,
) -> dict:
    """Extract verified sealed input into a new private /tmp child, not a restored DB.

    Returns the bound backup marker, not a successful restore marker. Any failure
    raises a redacted error; no result directory is created for rejected inputs.
    """
    extracted = False
    try:
        _require(expected_environment in {"test", "staging"}
                 and os.environ.get("BOOKER_RUNTIME_ENV") == expected_environment,
                 "expected non-production restore environment")
        _require(_known_revision(expected_schema_revision), "expected known schema revision")
        _private_directory(archive.parent)
        _private_directory(target.parent)
        _require(backup_support.validate_restore_target(target) == target,
                 "expected new canonical restore target")
        _require(not target.is_symlink(), "restore target must not be a symlink")
        _require(archive.parent not in target.parents, "target must be outside backup directory")
        for variable in ("BOOKER_BACKUP_DIR", "BOOKER_UPLOAD_DIR"):
            if configured := os.environ.get(variable):
                root = Path(configured).resolve()
                _require(target != root and root not in target.parents,
                         "target must be outside source storage")
        _require(archive.name.startswith("booker-pg-") and archive.suffix == ".bke",
                 "expected sealed PostgreSQL archive")
        _require(backup_evidence == archive.with_name(archive.name + ".evidence.json"),
                 "expected sidecar for selected archive")
        _regular_path(key_file)
        _require(archive.parent not in key_file.parents, "key must be outside backup directory")

        with tempfile.TemporaryDirectory(prefix=".pg-input-", dir=target.parent) as scratch:
            private = Path(scratch)
            copied = private / archive.name
            sidecar = private / backup_evidence.name
            _copy_regular(archive, copied, backup_crypto._max_bytes())
            _copy_regular(backup_evidence, sidecar, 8192)
            marker = backup_contract.verify_binding(sidecar, copied, "postgresql")
            _require(type(marker["version"]) is int and type(marker["archive_bytes"]) is int,
                     "invalid backup marker metadata")
            _require(marker["source_environment"] == expected_environment
                     and marker["schema_revision"] == expected_schema_revision
                     and marker["encryption"] == "sealed-aes-256-gcm-v1",
                     "unexpected source identity")
            _require(backup_crypto.archive_key_id(copied) == marker["encryption_key_id"],
                     "sealed key identity mismatch")
            plain = private / "archive.tar.gz"
            backup_crypto.unseal_archive(copied, key_file, plain)
            backup_support.verify_archive(plain)
            with tarfile.open(plain, "r:gz") as opened:
                members = _strict_members(opened)
                manifest = _verify_manifest(opened, marker, expected_schema_revision)
                _extract(opened, members, manifest, target)
                extracted = True
            return marker
    except Exception:  # noqa: BLE001 - redacted fail-closed input boundary
        if extracted:
            shutil.rmtree(target)
        # Underlying tar/crypto/OS errors may contain private paths or member names.
        raise RuntimeError("PostgreSQL restore input verification failed") from None
