"""L03 candidate envelope validation using fake metadata, never a DB or PG tool."""

import copy
import hashlib
import importlib
import json
from datetime import datetime, timezone
from pathlib import Path

import pytest

INFRA = Path(__file__).resolve().parents[3] / "infra"
BOOL_FIELDS = (
    "binding", "aead", "extract", "restore", "schema", "marker",
    "constraints", "uploads", "isolation", "cleanup",
)


@pytest.fixture
def marker_fixture(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(INFRA))
    builder = importlib.import_module("pg_restore_evidence")
    crypto = importlib.import_module("backup_crypto")
    contract = importlib.import_module("backup_contract")
    directory = tmp_path / "synthetic"
    directory.mkdir(mode=0o700)
    archive = directory / "booker-pg-fixture.bke"
    # Header-compatible placeholder only; no AEAD or restore proof is manufactured here.
    archive.write_bytes(crypto.MAGIC + b"\x01" * crypto.KEY_ID_BYTES + b"fake archive bytes")
    marker = {
        "version": 2, "kind": "backup", "status": "ok",
        "at": "2026-12-26T01:00:00+00:00", "created_at": "2026-12-26T00:59:00+00:00",
        "archive_id": "d7323720-98ca-4b07-a667-d50e98910a58",
        "archive": archive.name, "archive_sha256": contract.sha256(archive),
        "archive_bytes": archive.stat().st_size, "db_engine": "postgresql",
        "source_environment": "test", "encryption": "sealed-aes-256-gcm-v1",
        "encryption_key_id": "01" * 8, "schema_revision": "a1b2,c3d4",
        "manifest_sha256": "a" * 64, "postgresql_verification_sha256": "b" * 64,
        "attachments": {"count": 1, "bytes": 7, "identity_sha256": "c" * 64},
    }
    sidecar = archive.with_name(archive.name + ".evidence.json")
    sidecar.write_text(json.dumps(marker), encoding="utf-8")
    kwargs = {
        "selected_backup": copy.deepcopy(marker),
        "selected_sidecar_sha256": contract.sha256(sidecar),
        "expected_environment": "test",
        "manifest_sha256": marker["manifest_sha256"],
        "postgresql_verification_sha256": marker["postgresql_verification_sha256"],
        "schema_revision": marker["schema_revision"],
        "attachments": copy.deepcopy(marker["attachments"]),
        "verification": {
            "kind": "postgresql_operational_v1", "run_id": "synthetic-run",
            "candidate_sha": "d" * 40, "target_identity_sha256": "e" * 64,
            "client_version": "pg_restore (PostgreSQL) 16.16", "server_version": "16.16",
            **dict.fromkeys(BOOL_FIELDS, True),
        },
        "started_at": "2026-12-26T01:00:01+00:00",
        "finished_at": "2026-12-26T01:00:02.500000+00:00", "rto_seconds": 1.5,
    }
    return builder, archive, sidecar, kwargs


def test_pg_restore_evidence_builds_only_private_candidate(marker_fixture):
    builder, archive, sidecar, kwargs = marker_fixture
    before = {path.name: hashlib.sha256(path.read_bytes()).hexdigest()
              for path in archive.parent.iterdir()}
    payload = builder.build_pg_restore_evidence(archive, sidecar, **kwargs)
    assert payload["kind"] == "restore" and payload["version"] == 2 and payload["status"] == "ok"
    assert payload["verifier_version"] == "booker-restore-v2"
    assert payload["archive_id"] == kwargs["selected_backup"]["archive_id"]
    assert payload["archive_sha256"] == kwargs["selected_backup"]["archive_sha256"]
    assert payload["source_environment"] == "test"
    assert payload["manifest_sha256"] == kwargs["manifest_sha256"]
    assert payload["postgresql_verification_sha256"] == kwargs["postgresql_verification_sha256"]
    assert payload["schema_revision"] == "a1b2,c3d4"
    assert payload["attachments"] == kwargs["attachments"]
    assert payload["verification"] == kwargs["verification"]
    assert payload["at"] == payload["finished_at"]
    assert payload["rto_seconds"] == 1.5
    assert payload["source_watermark_at"] is None
    assert payload["rpo_seconds"] is None and payload["rpo_status"] == "unknown"
    assert len(json.dumps(payload).encode()) <= 8192
    assert before == {path.name: hashlib.sha256(path.read_bytes()).hexdigest()
                      for path in archive.parent.iterdir()}


def test_pg_restore_evidence_candidate_matches_monitor(marker_fixture, monkeypatch):
    from booker_api.config import settings
    from booker_api.ops_monitor import evidence_snapshot

    builder, archive, sidecar, kwargs = marker_fixture
    payload = builder.build_pg_restore_evidence(archive, sidecar, **kwargs)
    # Test-only explicit files demonstrate compatibility; the helper never publishes.
    (archive.parent / ".ops-backup.json").write_bytes(sidecar.read_bytes())
    (archive.parent / ".ops-restore.json").write_text(json.dumps(payload), encoding="utf-8")
    monkeypatch.setattr(settings, "database_url", "postgresql://unused/test")
    snapshot = evidence_snapshot(archive.parent, datetime.now(timezone.utc))
    assert snapshot["backup_binding"] == "ok"
    assert snapshot["restore_mismatch"] == 0
    assert snapshot["backup_not_restored"] == 0


@pytest.mark.parametrize("defect", ["key_id", "source_env", "missing_snapshot", "unsealed"])
def test_pg_restore_evidence_rejects_bad_bound_marker(marker_fixture, defect):
    builder, archive, sidecar, kwargs = marker_fixture
    marker = kwargs["selected_backup"]
    if defect == "key_id":
        marker["encryption_key_id"] = "02" * 8
    elif defect == "source_env":
        marker["source_environment"] = "production"
    elif defect == "missing_snapshot":
        marker.pop("postgresql_verification_sha256")
    elif defect == "unsealed":
        marker["encryption"] = "none"
    sidecar.write_text(json.dumps(marker), encoding="utf-8")
    kwargs["selected_sidecar_sha256"] = hashlib.sha256(sidecar.read_bytes()).hexdigest()
    with pytest.raises(ValueError, match="PostgreSQL restore evidence validation failed"):
        builder.build_pg_restore_evidence(archive, sidecar, **kwargs)


@pytest.mark.parametrize("field", BOOL_FIELDS)
@pytest.mark.parametrize("invalid", [False, 1, "true", None])
def test_pg_restore_evidence_requires_literal_boolean(marker_fixture, field, invalid):
    builder, archive, sidecar, kwargs = marker_fixture
    if invalid is None:
        kwargs["verification"].pop(field)
    else:
        kwargs["verification"][field] = invalid
    with pytest.raises(ValueError, match="PostgreSQL restore evidence validation failed"):
        builder.build_pg_restore_evidence(archive, sidecar, **kwargs)


@pytest.mark.parametrize("defect", [
    "archive_changed", "sidecar_changed", "wrong_sidecar", "selected_backup_changed",
    "wrong_manifest", "wrong_snapshot", "unknown_revision", "noncanonical_revision",
    "wrong_attachments", "truthy_count", "wrong_environment", "wrong_kind",
    "missing_metadata", "invalid_metadata", "extra_metadata", "malformed_timestamp",
    "backwards_time", "bad_rto", "nonfinite_rto", "symlink_archive",
])
def test_pg_restore_evidence_rejects_mismatch(marker_fixture, defect):
    builder, archive, sidecar, kwargs = marker_fixture
    if defect == "archive_changed":
        archive.write_bytes(b"changed")
    elif defect == "sidecar_changed":
        sidecar.write_text(sidecar.read_text() + "\n", encoding="utf-8")
    elif defect == "wrong_sidecar":
        other = sidecar.with_name("another.evidence.json")
        other.write_bytes(sidecar.read_bytes())
        sidecar = other
    elif defect == "selected_backup_changed":
        kwargs["selected_backup"]["archive_id"] = "03f344c7-1a9c-4c33-9aad-66b62b264ecd"
    elif defect == "wrong_manifest":
        kwargs["manifest_sha256"] = "f" * 64
    elif defect == "wrong_snapshot":
        kwargs["postgresql_verification_sha256"] = "f" * 64
    elif defect == "unknown_revision":
        kwargs["schema_revision"] = "unknown"
    elif defect == "noncanonical_revision":
        kwargs["schema_revision"] = "c3d4,a1b2"
    elif defect == "wrong_attachments":
        kwargs["attachments"]["bytes"] = 8
    elif defect == "truthy_count":
        kwargs["attachments"]["count"] = True
    elif defect == "wrong_environment":
        kwargs["expected_environment"] = "production"
    elif defect == "wrong_kind":
        kwargs["verification"]["kind"] = "sqlite"
    elif defect == "missing_metadata":
        kwargs["verification"].pop("target_identity_sha256")
    elif defect == "invalid_metadata":
        kwargs["verification"]["run_id"] = "private/path"
    elif defect == "extra_metadata":
        kwargs["verification"]["unexpected"] = "not-allowed"
    elif defect == "malformed_timestamp":
        kwargs["started_at"] = "2026-12-26T01:00:01"
    elif defect == "backwards_time":
        kwargs["finished_at"] = "2026-12-26T01:00:00+00:00"
    elif defect == "bad_rto":
        kwargs["rto_seconds"] = -1
    elif defect == "nonfinite_rto":
        kwargs["rto_seconds"] = float("nan")
    elif defect == "symlink_archive":
        new = archive.with_name("booker-pg-other.bke")
        archive.rename(new)
        archive.symlink_to(new)

    with pytest.raises(ValueError, match="PostgreSQL restore evidence validation failed"):
        builder.build_pg_restore_evidence(archive, sidecar, **kwargs)
    assert not (archive.parent / ".ops-restore.json").exists()
