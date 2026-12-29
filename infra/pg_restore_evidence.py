"""L03 successful PG evidence construction; no publishing, database or PG commands."""

from __future__ import annotations

import json
import math
import os
import re
import stat
from datetime import datetime
from pathlib import Path

import backup_contract
import backup_crypto

_BOOL_FIELDS = (
    "binding", "aead", "extract", "restore", "schema", "marker",
    "constraints", "uploads", "isolation", "cleanup",
)
_META_FIELDS = (
    "kind", "run_id", "candidate_sha", "target_identity_sha256", "client_version", "server_version",
)
_REVISION = re.compile(r"[A-Za-z0-9_]{1,64}")
_RUN_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")
_VERSION = re.compile(r"[A-Za-z0-9 .()+_-]{1,128}")


def _require(condition: bool) -> None:
    if not condition:
        raise ValueError("invalid PostgreSQL restore evidence")


def _hex(value: object, lengths: tuple[int, ...] = (64,)) -> bool:
    return (
        isinstance(value, str) and len(value) in lengths
        and all(char in "0123456789abcdef" for char in value)
    )


def _utc(value: str) -> datetime:
    parsed = datetime.fromisoformat(value)
    _require(parsed.tzinfo is not None and parsed.utcoffset().total_seconds() == 0)
    return parsed


def _known_revision(value: str) -> bool:
    revisions = value.split(",")
    return (
        all(_REVISION.fullmatch(part) and part.lower() != "unknown" for part in revisions)
        and revisions == sorted(set(revisions))
    )


def _attachments(value: dict) -> bool:
    return (
        isinstance(value, dict) and set(value) == {"count", "bytes", "identity_sha256"}
        and all(type(value[field]) is int and value[field] >= 0 for field in ("count", "bytes"))
        and _hex(value["identity_sha256"])
    )


def _private_regular(path: Path) -> None:
    _require(path.is_absolute() and path.resolve(strict=True) == path)
    parent = path.parent.stat()
    _require(stat.S_ISDIR(parent.st_mode) and parent.st_uid == os.geteuid()
             and not parent.st_mode & 0o077)
    metadata = path.lstat()
    _require(stat.S_ISREG(metadata.st_mode) and metadata.st_uid == os.geteuid())


def _verification(value: dict) -> bool:
    return (
        isinstance(value, dict)
        and set(value) == {*_BOOL_FIELDS, *_META_FIELDS}
        and value["kind"] == "postgresql_operational_v1"
        and all(value[field] is True for field in _BOOL_FIELDS)
        and isinstance(value["run_id"], str) and _RUN_ID.fullmatch(value["run_id"]) is not None
        and _hex(value["candidate_sha"], (40, 64))
        and _hex(value["target_identity_sha256"])
        and all(isinstance(value[field], str) and value[field].strip()
                and _VERSION.fullmatch(value[field]) is not None
                for field in ("client_version", "server_version"))
    )


def build_pg_restore_evidence(
    archive: Path,
    backup_evidence: Path,
    *,
    selected_backup: dict,
    selected_sidecar_sha256: str,
    expected_environment: str,
    manifest_sha256: str,
    postgresql_verification_sha256: str,
    schema_revision: str,
    attachments: dict,
    verification: dict,
    started_at: str,
    finished_at: str,
    rto_seconds: float,
) -> dict:
    """Return a successful candidate envelope, never write an .ops marker.

    The controller must supply the original marker returned by authenticated input
    extraction, the exact sidecar SHA-256 captured at selection, and independently
    observed manifest/snapshot digests, restored revision/attachment summary and
    canonical postcondition evidence from that same run (including cleanup).
    The selected archive and sidecar must still be private canonical regular
    files and bind to the same marker. RTO is the caller's measured monotonic drill
    duration; this helper does not measure time or prove recovery conditions.
    RPO remains explicitly unknown: a timestamp or duration alone proves no
    coordinated database/uploads watermark. No publication or database operation
    occurs here. The future controller must invalidate old evidence before work,
    publish atomically only on success, and handle any failure including publication.
    """
    try:
        _require(expected_environment in ("test", "staging"))
        _require(_hex(selected_sidecar_sha256)
                 and _hex(manifest_sha256) and _hex(postgresql_verification_sha256))
        _require(_known_revision(schema_revision) and _attachments(attachments))
        _require(_verification(verification))
        started, finished = _utc(started_at), _utc(finished_at)
        _require(started <= finished
                 and type(rto_seconds) in (int, float)
                 and math.isfinite(rto_seconds) and rto_seconds >= 0)
        _require(archive.name.startswith("booker-pg-") and archive.suffix == ".bke")
        _require(backup_evidence == archive.with_name(archive.name + ".evidence.json"))
        for path in (archive, backup_evidence):
            _private_regular(path)
        _require(backup_evidence.stat().st_size <= 8192)
        _require(backup_contract.sha256(backup_evidence) == selected_sidecar_sha256)
        marker = backup_contract.verify_binding(backup_evidence, archive, "postgresql")
        _require(marker == selected_backup
                 and backup_contract.sha256(backup_evidence) == selected_sidecar_sha256)
        _require(type(marker["version"]) is int and type(marker["archive_bytes"]) is int)
        _require(_utc(marker["created_at"]) <= _utc(marker["at"]) <= started)
        _require(marker["source_environment"] == expected_environment
                 and marker["encryption"] == "sealed-aes-256-gcm-v1"
                 and _hex(marker["encryption_key_id"], (16,))
                 and backup_crypto.archive_key_id(archive) == marker["encryption_key_id"])
        _require(marker["manifest_sha256"] == manifest_sha256
                 and marker["postgresql_verification_sha256"] == postgresql_verification_sha256
                 and marker["schema_revision"] == schema_revision
                 and _attachments(marker["attachments"]) and marker["attachments"] == attachments)
        payload = {
            "version": 2, "kind": "restore", "status": "ok",
            "at": finished.isoformat(), "started_at": started.isoformat(),
            "finished_at": finished.isoformat(), "archive_id": marker["archive_id"],
            "archive_sha256": marker["archive_sha256"], "db_engine": "postgresql",
            "source_environment": expected_environment, "schema_revision": schema_revision,
            "attachments": dict(attachments), "verifier_version": backup_contract.VERIFIER_VERSION,
            "manifest_sha256": manifest_sha256,
            "postgresql_verification_sha256": postgresql_verification_sha256,
            "verification": dict(verification), "rto_seconds": rto_seconds,
            "source_watermark_at": None, "rpo_seconds": None, "rpo_status": "unknown",
        }
        _require(len(json.dumps(payload, sort_keys=True, separators=(",", ":"), allow_nan=False)
                     .encode("utf-8")) <= 8192)
        return payload
    except Exception:  # noqa: BLE001 - prevent accidental paths/credentials in output
        raise ValueError("PostgreSQL restore evidence validation failed") from None
