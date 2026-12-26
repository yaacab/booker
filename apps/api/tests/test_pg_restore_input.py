"""PG restore input acceptance with synthetic archives only; no PG clients or DB."""

import hashlib
import importlib
import io
import json
import os
import tarfile
from pathlib import Path

import pytest

INFRA = Path(__file__).resolve().parents[3] / "infra"
REVISION = "c13a45b67c89"


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


@pytest.fixture
def modules(monkeypatch):
    monkeypatch.syspath_prepend(str(INFRA))
    monkeypatch.setenv("BOOKER_RUNTIME_ENV", "test")
    monkeypatch.setenv("BOOKER_BACKUP_FORMAT", "sealed")
    monkeypatch.delenv("BOOKER_BACKUP_DIR", raising=False)
    monkeypatch.delenv("BOOKER_UPLOAD_DIR", raising=False)
    return (
        importlib.import_module("backup_support"),
        importlib.import_module("backup_crypto"),
        importlib.import_module("backup_contract"),
        importlib.import_module("pg_restore_input"),
    )


def _fixture(tmp_path, modules, *, manifest_change=None, unsafe=None):
    support, crypto, contract, _ = modules
    src = tmp_path / "source"
    src.mkdir(mode=0o700)
    (src / "booker.dump").write_bytes(b"PGDMPsynthetic-not-an-actual-dump")
    (src / "uploads").mkdir()
    (src / "uploads" / "sample").write_bytes(b"synthetic upload")
    if unsafe == "extra_file":
        (src / "unrelated.txt").write_text("extra")
    if unsafe == "bad_header":
        (src / "booker.dump").write_bytes(b"wrong header")
    if unsafe == "size_limit":
        (src / "uploads" / "sample").write_bytes(b"x" * 2048)
    support.write_manifest(src)
    manifest_path = src / "backup-manifest.json"
    manifest = json.loads(manifest_path.read_text())
    if unsafe == "both_engines":
        (src / "booker.db").write_bytes(b"not a database")
        manifest["files"].append({"path": "booker.db", "size": 14,
                                  "sha256": hashlib.sha256(b"not a database").hexdigest()})
    manifest["schema_revision"] = REVISION
    manifest["postgresql_verification"] = {
        "version": 1,
        "schema_revision": REVISION,
        "table_counts": {"users": 1, "organizations": 1, "support_tickets": 1},
        "synthetic_marker_sha256": "a" * 64,
        "snapshot_started_at": manifest["created_at"],
    }
    if manifest_change:
        manifest_change(manifest)
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    plain = tmp_path / "plain.tar.gz"
    with tarfile.open(plain, "w:gz") as tar:
        for path in sorted(src.iterdir()):
            tar.add(path, arcname=path.name)
        if unsafe == "symlink":
            entry = tarfile.TarInfo("uploads/link")
            entry.type = tarfile.SYMTYPE
            entry.linkname = "/tmp"
            tar.addfile(entry)
        elif unsafe in {"traversal", "duplicate"}:
            entry = tarfile.TarInfo("../outside" if unsafe == "traversal" else "booker.dump")
            entry.size = 1
            tar.addfile(entry, io.BytesIO(b"x"))
        elif unsafe == "extra_dir":
            entry = tarfile.TarInfo("unrelated")
            entry.type = tarfile.DIRTYPE
            tar.addfile(entry)
    backup_dir = tmp_path / "backups"
    backup_dir.mkdir(mode=0o700)
    key = tmp_path / "key"
    key.write_bytes(os.urandom(32))
    key.chmod(0o600)
    archive = backup_dir / "booker-pg-fixture.bke"
    crypto.seal_archive(plain, key, archive)
    contract.record_backup(backup_dir / ".ops-backup.json", archive, manifest_path)
    sidecar = archive.with_name(archive.name + ".evidence.json")
    marker = json.loads(sidecar.read_text())
    marker["postgresql_verification_sha256"] = _digest(manifest["postgresql_verification"])
    sidecar.write_text(json.dumps(marker), encoding="utf-8")
    return archive, sidecar, key, tmp_path / "result"


def _extract(modules, paths, **kwargs):
    archive, sidecar, key, target = paths
    options = {"expected_environment": "test", "expected_schema_revision": REVISION}
    options.update(kwargs)
    return modules[-1].extract_pg_restore_input(archive, sidecar, key, target, **options)


def test_sealed_input_is_extracted_and_bound_without_pg_tools(tmp_path, modules):
    paths = _fixture(tmp_path, modules)
    archive, sidecar, key, target = paths
    original = [path.read_bytes() for path in (archive, sidecar, key)]
    marker = _extract(modules, paths)
    assert marker["db_engine"] == "postgresql"
    assert marker["schema_revision"] == REVISION
    assert (target / "booker.dump").read_bytes().startswith(b"PGDMP")
    assert (target / "uploads" / "sample").read_bytes() == b"synthetic upload"
    assert target.stat().st_mode & 0o777 == 0o700
    assert (target / "booker.dump").stat().st_mode & 0o777 == 0o600
    assert [path.read_bytes() for path in (archive, sidecar, key)] == original


@pytest.mark.parametrize("defect", [
    "missing_sidecar", "wrong_sidecar", "wrong_engine", "wrong_revision", "manifest_hash",
    "snapshot_hash", "wrong_key", "ciphertext", "ciphertext_rebound", "unknown_revision",
    "wrong_environment", "snapshot_revision", "symlink", "traversal", "duplicate",
    "extra_file", "extra_dir", "both_engines", "bad_header", "size_limit",
])
def test_bad_input_never_leaves_result(tmp_path, modules, monkeypatch, defect):
    change = None
    if defect == "unknown_revision":
        change = lambda m: m.update(schema_revision="unknown")
    elif defect == "wrong_environment":
        change = lambda m: m.update(source_environment="production")
    elif defect == "snapshot_revision":
        change = lambda m: m["postgresql_verification"].update(schema_revision="other")
    paths = _fixture(tmp_path, modules, manifest_change=change, unsafe=defect)
    archive, sidecar, key, target = paths
    marker = json.loads(sidecar.read_text())
    if defect == "missing_sidecar":
        sidecar.unlink()
    elif defect == "wrong_sidecar":
        wrong = sidecar.parent / ".ops-backup.json"
        wrong.write_text(json.dumps(marker))
        paths = (archive, wrong, key, target)
    elif defect in {"wrong_engine", "wrong_revision", "manifest_hash", "snapshot_hash"}:
        field, value = {
            "wrong_engine": ("db_engine", "sqlite"),
            "wrong_revision": ("schema_revision", "elsewhere"),
            "manifest_hash": ("manifest_sha256", "0" * 64),
            "snapshot_hash": ("postgresql_verification_sha256", "0" * 64),
        }[defect]
        marker[field] = value
        sidecar.write_text(json.dumps(marker))
    elif defect == "wrong_key":
        key.write_bytes(os.urandom(32))
    elif defect in {"ciphertext", "ciphertext_rebound"}:
        changed = bytearray(archive.read_bytes())
        changed[-1] ^= 1
        archive.write_bytes(changed)
        if defect == "ciphertext_rebound":
            marker["archive_sha256"] = hashlib.sha256(changed).hexdigest()
            sidecar.write_text(json.dumps(marker))
    elif defect == "size_limit":
        monkeypatch.setenv("BOOKER_BACKUP_MAX_RESTORE_BYTES", "1024")
    with pytest.raises((ValueError, RuntimeError, OSError)):
        _extract(modules, paths)
    assert not target.exists()


def test_existing_target_and_symlinked_source_fail_closed(tmp_path, modules):
    paths = _fixture(tmp_path, modules)
    archive, sidecar, key, target = paths
    target.mkdir()
    sentinel = target / "keep"
    sentinel.write_text("unchanged")
    with pytest.raises((ValueError, RuntimeError, OSError)):
        _extract(modules, paths)
    assert sentinel.read_text() == "unchanged"
    other = tmp_path / "linked"
    other.symlink_to(archive.parent, target_is_directory=True)
    with pytest.raises((ValueError, RuntimeError, OSError)):
        _extract(modules, (other / archive.name, other / sidecar.name, key, tmp_path / "new-result"))
    assert not (tmp_path / "new-result").exists()


def test_target_source_storage_and_environment_guard(tmp_path, modules, monkeypatch):
    paths = _fixture(tmp_path, modules)
    archive, sidecar, key, target = paths
    with pytest.raises(RuntimeError):
        _extract(modules, (archive, sidecar, key, archive.parent / "result"))
    monkeypatch.setenv("BOOKER_UPLOAD_DIR", str(target.parent))
    with pytest.raises(RuntimeError):
        _extract(modules, paths)
    monkeypatch.delenv("BOOKER_UPLOAD_DIR")
    monkeypatch.setenv("BOOKER_RUNTIME_ENV", "production")
    with pytest.raises(RuntimeError):
        _extract(modules, paths)
    assert not target.exists()
    assert not (archive.parent / "result").exists()


def test_symlink_sidecar_and_key_are_rejected(tmp_path, modules):
    paths = _fixture(tmp_path, modules)
    archive, sidecar, key, target = paths
    alternate = sidecar.with_name("alternate")
    sidecar.rename(alternate)
    sidecar.symlink_to(alternate)
    with pytest.raises(RuntimeError):
        _extract(modules, paths)
    sidecar.unlink()
    alternate.rename(sidecar)
    key_link = tmp_path / "key-link"
    key_link.symlink_to(key)
    with pytest.raises(RuntimeError):
        _extract(modules, (archive, sidecar, key_link, target))
    assert not target.exists()
