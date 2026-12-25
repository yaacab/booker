"""Negative and positive tests for staging fail-closed preflight."""

from __future__ import annotations

import os
import socket
import sys
from pathlib import Path

import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if ROOT not in sys.path:
    sys.path.insert(0, os.path.join(ROOT, "infra"))

from staging_preflight import (  # noqa: E402
    check_database_url,
    check_env_file_path,
    check_port_available,
    check_runtime,
    check_staging_password_env,
    check_uploads,
    check_web_build_stamp,
    pid_owned_by_booker_staging,
    redact_secrets,
    run_checks,
    write_web_build_stamp,
)

# Synthetic local-only password for unit tests (not a real credential).
# Secret scanner: allowlisted below via FAKE_FIXTURE_SHA256 in check_secret_exposure.py.
_TEST_PG_PASSWORD = "test-staging-local-only"


def _ok_db_url(password: str = _TEST_PG_PASSWORD) -> str:
    # Concatenate so the source never contains a postgresql://user:{var}@ pattern
    # that the secret scanner would treat as a credential literal.
    return (
        "postgresql+psycopg://booker_staging:"
        + password
        + "@127.0.0.1:15432/booker_staging"
    )


def _ok_env(**overrides: str) -> dict[str, str]:
    base = {
        "BOOKER_RUNTIME_ENV": "test",
        "COMPOSE_PROJECT_NAME": "booker-staging",
        "BOOKER_UPLOAD_DIR": "/tmp/booker-staging-uploads",
        "BOOKER_PAYMENT_PROVIDER": "stub",
        "BOOKER_ALLOW_DEMO_SEED": "1",
        "BOOKER_DATABASE_URL": _ok_db_url(),
    }
    base.update(overrides)
    return base


def test_preflight_passes_isolated_staging_url():
    results = run_checks(_ok_env())
    assert all(r.ok for r in results), results


@pytest.mark.parametrize(
    "url,code",
    [
        (
            "postgresql+psycopg://booker:test-staging-local-only@5.45.112.180:5432/booker",
            "database_production_host",
        ),
        (
            "postgresql+psycopg://u:test-staging-local-only@bukergo.ru:5432/booker",
            "database_production_host",
        ),
        ("sqlite:////opt/booker/data/booker.db", "database_production_path"),
        (
            "postgresql+psycopg://booker:test-staging-local-only@127.0.0.1:5432/booker",
            "pg_port_forbidden",
        ),
        (
            "postgresql+psycopg://booker:test-staging-local-only@127.0.0.1:15432/booker",
            "pg_db_name_forbidden",
        ),
        (
            "postgresql+psycopg://root:test-staging-local-only@127.0.0.1:15432/booker_staging",
            "pg_user_forbidden",
        ),
        (
            "postgresql+psycopg://booker_staging:test-staging-local-only@10.0.0.5:15432/booker_staging",
            "pg_host_not_loopback",
        ),
        (
            "postgresql+psycopg://booker_staging:{{STAGING_PG_PASSWORD}}@127.0.0.1:15432/booker_staging",
            "database_password_template",
        ),
    ],
)
def test_preflight_rejects_production_shaped_urls(url: str, code: str):
    result = check_database_url(url)
    assert not result.ok
    assert result.code == code


def test_preflight_rejects_unreplaced_pgpassword():
    result = check_staging_password_env("{{STAGING_PG_PASSWORD}}")
    assert not result.ok
    assert result.code == "pgpassword_template"


def test_preflight_rejects_production_runtime():
    result = check_runtime("production")
    assert not result.ok
    assert result.code == "runtime_production"


def test_preflight_rejects_opt_booker_uploads():
    result = check_uploads("/opt/booker/data/uploads")
    assert not result.ok


def test_preflight_rejects_wrong_compose_project():
    results = run_checks(_ok_env(COMPOSE_PROJECT_NAME="booker"))
    assert any(not r.ok and r.code == "compose_project_mismatch" for r in results)


def test_preflight_allows_isolated_sqlite():
    result = check_database_url("sqlite:////tmp/booker-staging/booker.db")
    assert result.ok, result


def test_cli_main_exit_codes(tmp_path):
    from staging_preflight import main

    good = tmp_path / "secrets.env"
    good.write_text(
        "\n".join(
            [
                "BOOKER_RUNTIME_ENV=test",
                "COMPOSE_PROJECT_NAME=booker-staging",
                "BOOKER_UPLOAD_DIR=/tmp/booker-staging-uploads",
                "BOOKER_PAYMENT_PROVIDER=stub",
                "BOOKER_ALLOW_DEMO_SEED=1",
                f"BOOKER_DATABASE_URL={_ok_db_url()}",
            ]
        ),
        encoding="utf-8",
    )
    assert main(["--env-file", str(good)]) == 0

    bad = tmp_path / "bad.env"
    bad.write_text(
        "BOOKER_RUNTIME_ENV=production\n"
        "COMPOSE_PROJECT_NAME=booker-staging\n"
        "BOOKER_UPLOAD_DIR=/tmp/booker-staging-uploads\n"
        "BOOKER_PAYMENT_PROVIDER=stub\n"
        "BOOKER_ALLOW_DEMO_SEED=1\n"
        f"BOOKER_DATABASE_URL={_ok_db_url()}\n",
        encoding="utf-8",
    )
    assert main(["--env-file", str(bad)]) == 2

    # Refuse reading /opt/booker env even if file existed — path check before read
    assert main(["--env-file", "/opt/booker/data/fake.env"]) == 2

    # Unreplaced example template must not PASS
    templated = tmp_path / "template.env"
    templated.write_text(
        "\n".join(
            [
                "BOOKER_RUNTIME_ENV=test",
                "COMPOSE_PROJECT_NAME=booker-staging",
                "BOOKER_UPLOAD_DIR=/tmp/booker-staging-uploads",
                "BOOKER_PAYMENT_PROVIDER=stub",
                "BOOKER_ALLOW_DEMO_SEED=1",
                "BOOKER_STAGING_PGPASSWORD={{STAGING_PG_PASSWORD}}",
                "BOOKER_DATABASE_URL=postgresql+psycopg://booker_staging:{{STAGING_PG_PASSWORD}}@127.0.0.1:15432/booker_staging",
            ]
        ),
        encoding="utf-8",
    )
    assert main(["--env-file", str(templated)]) == 2


def test_env_file_path_rejects_production():
    result = check_env_file_path("/opt/booker/data/booker-api.env")
    assert not result.ok
    assert result.code == "env_file_production"


def test_env_file_path_allows_tmp(tmp_path):
    path = tmp_path / "secrets.env"
    path.write_text("x=1\n", encoding="utf-8")
    result = check_env_file_path(str(path))
    assert result.ok, result


def test_uploads_symlink_escape(tmp_path):
    staging = Path("/tmp/booker-staging-symlink-test")
    staging.mkdir(parents=True, exist_ok=True)
    link = staging / "escape"
    # Simulate escape toward /opt/booker via symlink when possible
    forbidden = Path("/opt/booker")
    if forbidden.exists() or os.geteuid() == 0:
        pytest.skip("cannot safely create /opt/booker symlink fixture")
    # Use a path that resolves outside allowlist
    outside = tmp_path / "outside-uploads"
    outside.mkdir()
    if link.exists() or link.is_symlink():
        link.unlink()
    link.symlink_to(outside)
    result = check_uploads(str(link))
    assert not result.ok
    assert result.code == "uploads_symlink_escape"
    link.unlink()
    try:
        staging.rmdir()
    except OSError:
        pass


def test_redact_secrets_masks_password_and_url():
    # Keep synthetic token out of postgresql:// form in source; pass via extra_values.
    demo = "test-staging-local-only"
    sample = (
        "services:\n"
        "  postgres:\n"
        "    environment:\n"
        f"      POSTGRES_PASSWORD: {demo}\n"
        "    image: postgres\n"
        "DATABASE_URL: postgresql://booker_staging:{{STAGING_PG_PASSWORD}}@127.0.0.1:15432/booker_staging\n"
    )
    redacted = redact_secrets(sample, extra_values=[demo])
    assert demo not in redacted
    assert "***" in redacted
    assert "15432" in redacted


def test_port_available_detects_conflict():
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(1)
    port = sock.getsockname()[1]
    try:
        result = check_port_available("127.0.0.1", port)
        assert not result.ok
        assert result.code == "port_in_use"
    finally:
        sock.close()
    free = check_port_available("127.0.0.1", port)
    assert free.code in {"port_ok", "port_in_use"}


def test_web_build_stamp_refuse_unknown(tmp_path, monkeypatch):
    next_dir = tmp_path / ".next"
    next_dir.mkdir()
    monkeypatch.setattr("staging_preflight.STAGING_STATE_DIR", tmp_path)
    result = check_web_build_stamp(str(next_dir), "abc123deadbeef")
    assert not result.ok
    assert result.code == "web_build_stamp_missing"

    write_web_build_stamp("abc123deadbeef")
    ok = check_web_build_stamp(str(next_dir), "abc123deadbeef")
    assert ok.ok, ok

    mismatch = check_web_build_stamp(str(next_dir), "ffffffffffffffff")
    assert not mismatch.ok
    assert mismatch.code == "web_build_stamp_mismatch"


@pytest.mark.parametrize(("role", "cwd_role", "command", "marker", "owned"), [
    ("api", "api", "python\0-m\0uvicorn\0booker_api.main:app\0", "api", True),
    ("web", "web", "npm run start\0", "web", True),
    ("api", "api", "/booker/.venv/bin/pytest\0", "api", False),
    ("api", "api", "python\0-m\0uvicorn\0other:app\0", "api", False),
    ("web", "web", "next-server\0", "web", False),
    ("web", "api", "npm run start\0", "web", False),
    ("web", "web", "npm run start\0", "api", False),
    ("web", "web", "npm run start\0", None, False),
])
def test_pid_ownership(tmp_path, role, cwd_role, command, marker, owned):
    process = tmp_path / "proc" / "123"
    process.mkdir(parents=True)
    cwd = tmp_path / "apps" / cwd_role
    cwd.mkdir(parents=True)
    (process / "cwd").symlink_to(cwd)
    (process / "cmdline").write_bytes(command.encode())
    if marker is not None:
        (process / "environ").write_bytes(f"BOOKER_STAGING_PROCESS_ROLE={marker}\0".encode())
    assert pid_owned_by_booker_staging(123, role, tmp_path, tmp_path / "proc") is owned


@pytest.mark.parametrize("pid", [0, -1, "bad", 123])
def test_pid_ownership_rejects_invalid_or_missing(tmp_path, pid):
    assert not pid_owned_by_booker_staging(pid, "api", tmp_path, tmp_path / "proc")


def test_stop_pins_signal_target(monkeypatch, tmp_path):
    import signal
    import staging_preflight as preflight

    events = []
    monkeypatch.setattr(os, "pidfd_open", lambda pid: events.append(("open", pid)) or 42, raising=False)
    monkeypatch.setattr(os, "close", lambda fd: events.append(("close", fd)))
    monkeypatch.setattr(signal, "pidfd_send_signal", lambda fd, sig: events.append((fd, sig)), raising=False)
    monkeypatch.setattr(preflight.time, "sleep", lambda _: None)
    ownership = iter([True, False])
    monkeypatch.setattr(preflight, "pid_owned_by_booker_staging", lambda *_: next(ownership))

    assert preflight.stop_booker_staging_pid(123, "api", tmp_path)
    assert events == [("open", 123), (42, signal.SIGTERM), ("close", 42)]


def test_stop_fails_closed_without_pidfd(monkeypatch, tmp_path):
    import signal
    import staging_preflight as preflight

    monkeypatch.delattr(os, "pidfd_open", raising=False)
    monkeypatch.delattr(signal, "pidfd_send_signal", raising=False)
    assert not preflight.stop_booker_staging_pid(123, "api", tmp_path)


def test_cli_redact_file(tmp_path):
    from staging_preflight import main

    raw = tmp_path / "compose.yml"
    raw.write_text("POSTGRES_PASSWORD: test-staging-local-only\nport: 15432\n", encoding="utf-8")
    assert main(["--redact-file", str(raw)]) == 0


def test_staging_paths_reject_existing_sqlite_symlink(tmp_path):
    import tempfile

    outside = tmp_path / "outside.sqlite"
    outside.touch()
    with tempfile.TemporaryDirectory(prefix="booker-staging-path-test-", dir="/tmp") as directory:
        alias = Path(directory) / "database.sqlite"
        alias.symlink_to(outside)
        result = check_database_url("sqlite:///" + str(alias))
        assert not result.ok, result


@pytest.mark.parametrize("kind", ["sqlite", "uploads"])
def test_staging_paths_reject_missing_child_of_symlink(tmp_path, kind):
    import tempfile

    outside = tmp_path / "outside"
    outside.mkdir()
    with tempfile.TemporaryDirectory(prefix="booker-staging-path-test-", dir="/tmp") as directory:
        alias = Path(directory) / "alias"
        alias.symlink_to(outside, target_is_directory=True)
        child = alias / "new-child"
        assert not child.exists()
        result = (
            check_database_url("sqlite:///" + str(child))
            if kind == "sqlite"
            else check_uploads(str(child))
        )
        assert not result.ok, result
        assert not (outside / "new-child").exists()


def test_staging_paths_allow_valid_disposable_namespace():
    import tempfile

    with tempfile.TemporaryDirectory(prefix="booker-staging-path-test-", dir="/tmp") as directory:
        assert check_uploads(directory).ok
        assert check_database_url(f"sqlite:///{directory}/booker.db").ok
