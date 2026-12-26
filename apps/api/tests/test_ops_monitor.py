"""Aggregate local diagnostics, privacy, and alert state transitions."""

import hashlib
import json
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.responses import PlainTextResponse
from fastapi.testclient import TestClient
from sqlalchemy.exc import SQLAlchemyError

from booker_api import ops_monitor
from booker_api.config import settings
from booker_api.models import (
    EmailOutbox,
    ReconciliationDiscrepancy,
    ReconciliationRun,
    SupportMessage,
    SupportTicket,
    User,
)
from booker_api.ops_http import OpsHttpMiddleware, metric_line
from booker_api.ops_monitor import (
    Signal,
    database_snapshot,
    evidence_snapshot,
    http_signals,
    run_cycle,
    snapshot_signals,
)


def test_http_metric_uses_route_template_and_does_not_change_response(monkeypatch):
    app = FastAPI()
    app.add_middleware(OpsHttpMiddleware)

    @app.get("/items/{item_id}")
    def item(item_id: str):
        return PlainTextResponse("ok")

    recorded = []
    monkeypatch.setattr("booker_api.ops_http.logger.info", recorded.append)
    with TestClient(app) as client:
        response = client.get("/items/secret-123?email=private@example.org")
    assert response.status_code == 200
    assert len(recorded) == 1
    assert json.loads(recorded[0].split(" ", 1)[1])["route"] == "/items/{item_id}"
    assert "secret-123" not in recorded[0]
    assert "private@example.org" not in recorded[0]

    monkeypatch.setattr("booker_api.ops_http.logger.info", lambda _line: 1 / 0)
    with TestClient(app) as client:
        assert client.get("/items/another-secret").status_code == 200


def test_http_thresholds_and_untrusted_route_labels(monkeypatch):
    monkeypatch.setattr("booker_api.ops_monitor.settings.ops_http_5xx_threshold", 2)
    monkeypatch.setattr("booker_api.ops_monitor.settings.ops_slow_count_threshold", 2)
    allowed = {"/items/{item_id}"}
    line = metric_line({"route": SimpleNamespace(path="/items/{item_id}"), "method": "GET"}, 503, 2100)
    malicious = 'BOOKER_HTTP_METRIC {"route":"/items/private-id","status":503,"latency_ms":3000}'
    signals = http_signals([line, line, malicious], allowed)
    assert {signal.key for signal in signals} == {
        "http_5xx:/items/{item_id}", "http_slow:/items/{item_id}"
    }
    assert all("private-id" not in signal.key for signal in signals)


def test_outbox_and_reconciliation_are_aggregate_only(SessionLocal):
    now = datetime.now(timezone.utc)
    with SessionLocal() as db:
        run = ReconciliationRun(
            provider="test", merchant="private-merchant", report_id="private-report",
            content_sha256="a" * 64, period_start=now - timedelta(days=1), period_end=now,
            status="failed", received_at=now - timedelta(hours=1),
        )
        db.add(run)
        db.flush()
        db.add(ReconciliationDiscrepancy(run_id=run.id, fingerprint="b" * 64, kind="amount", status="open"))
        db.add(EmailOutbox(
            idempotency_key="private-key", recipient_email="private@example.org",
            subject="Private subject", body="Private body", status="failed", attempts=3,
            created_at=now - timedelta(hours=2),
        ))
        db.add(EmailOutbox(
            idempotency_key="private-support-key", recipient_email="staff@example.org",
            subject="Private support subject", body="Private support body",
            template="support.first_response_overdue", status="uncertain", attempts=1,
            created_at=now - timedelta(minutes=15),
        ))
        db.commit()
        snapshot = database_snapshot(db, now)
    assert snapshot["outbox_backlog"] == 1
    assert snapshot["outbox_repeat_failures"] == 1
    assert snapshot["support_email_uncertain"] == 1
    assert Signal("support_email_uncertain", "warning", 1) in snapshot_signals(snapshot)
    assert snapshot["reconciliation_open"] == 1
    assert snapshot["reconciliation_failed_runs"] == 1
    serialized = json.dumps(snapshot)
    assert "private" not in serialized


def test_support_overdue_monitor_aggregates_without_ticket_data(SessionLocal, monkeypatch):
    now = datetime(2026, 10, 3, 12, 0, tzinfo=timezone.utc)
    with SessionLocal() as db:
        user = User(email="private-support@example.org", full_name="Private Owner",
                    password_hash="test")
        db.add(user)
        db.flush()
        overdue = SupportTicket(author_user_id=user.id, category="incident",
                                subject="Private incident", body="Private details", status="open",
                                priority="urgent", urgency_code="event_day_no_show",
                                response_due_at=now - timedelta(minutes=1))
        answered = SupportTicket(author_user_id=user.id, category="incident",
                                 subject="Answered", body="Private details", status="open",
                                 priority="urgent", urgency_code="event_day_no_show",
                                 response_due_at=now - timedelta(minutes=2))
        db.add_all([overdue, answered])
        db.flush()
        db.add(SupportMessage(ticket_id=answered.id, author_user_id=user.id,
                              author_kind="operator", body="Private reply",
                              idempotency_key_hash="a" * 64, request_fingerprint="b" * 64,
                              created_at=now - timedelta(minutes=1)))
        db.commit()
        snapshot = database_snapshot(db, now)
    assert snapshot["support_overdue_unanswered"] == 1
    assert snapshot["support_without_eligible_staff"] == 1
    assert snapshot["support_sla_calendar_unavailable"] == 0
    assert Signal("support_overdue_unanswered", "warning", 1) in snapshot_signals(snapshot)
    assert Signal("support_without_eligible_staff", "critical", 1) in snapshot_signals(snapshot)
    assert "private" not in json.dumps(snapshot).lower()

    with SessionLocal() as db:
        db.add(User(email="eligible-admin@example.org", full_name="Eligible Admin",
                    password_hash="test", is_platform_admin=True,
                    email_verified_at=now, totp_enabled=True))
        db.commit()
        staffed_snapshot = database_snapshot(db, now)
    assert staffed_snapshot["support_without_eligible_staff"] == 0

    monkeypatch.setattr(settings, "support_sla_schedule_json", "")
    with SessionLocal() as db:
        bad_snapshot = database_snapshot(db, now)
    assert bad_snapshot["support_sla_calendar_unavailable"] == 1
    assert Signal("support_sla_calendar_unavailable", "warning", 1) in snapshot_signals(bad_snapshot)


def _pg_restore_evidence(tmp_path, monkeypatch):
    # Synthetic metadata only: no claim that these bytes are a real PG archive.
    monkeypatch.setattr(settings, "database_url", "postgresql://unused/test")
    stamp = datetime.now(timezone.utc).isoformat()
    archive = tmp_path / "booker-pg-synthetic.bke"
    archive.write_bytes(b"synthetic archive identity")
    backup = {
        "version": 2, "kind": "backup", "status": "ok", "at": stamp,
        "archive_id": "d7323720-98ca-4b07-a667-d50e98910a58",
        "archive": archive.name, "archive_sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
        "archive_bytes": archive.stat().st_size, "db_engine": "postgresql",
        "schema_revision": "a1b2c3d4e5f6", "source_environment": "test",
        "encryption": "sealed-aes-256-gcm-v1", "encryption_key_id": "ab" * 8,
        "manifest_sha256": "a" * 64, "postgresql_verification_sha256": "b" * 64,
        "attachments": {"count": 1, "bytes": 7, "identity_sha256": "c" * 64},
    }
    restore = {
        **{key: backup[key] for key in ("version", "status", "at", "archive_id",
             "archive_sha256", "db_engine", "schema_revision", "attachments",
             "manifest_sha256", "postgresql_verification_sha256")},
        "kind": "restore", "started_at": stamp, "finished_at": stamp,
        "verifier_version": "booker-restore-v2",
        "rto_seconds": 1, "rpo_status": "unknown", "rpo_seconds": None,
        "source_watermark_at": None,
        # L03 canonical verification names: these are booleans, not truthy strings.
        "verification": {
            "kind": "postgresql_operational_v1", "run_id": "synthetic-run",
            "candidate_sha": "d" * 40, "target_identity_sha256": "e" * 64,
            "client_version": "16.16", "server_version": "16.16",
            **dict.fromkeys(("binding", "aead", "extract", "restore", "schema",
                             "marker", "constraints", "uploads", "isolation", "cleanup"), True),
        },
    }
    return archive, backup, restore


def _write_pg_restore_evidence(tmp_path, archive, backup, restore):
    (tmp_path / ".ops-backup.json").write_text(json.dumps(backup), encoding="utf-8")
    archive.with_name(archive.name + ".evidence.json").write_text(
        json.dumps(backup), encoding="utf-8",
    )
    (tmp_path / ".ops-restore.json").write_text(json.dumps(restore), encoding="utf-8")


@pytest.mark.parametrize("defect", [
    "legacy", "unknown", "wrong_kind", "missing_bool", "truthy_bool", "cleanup_failed",
    "missing_run", "wrong_manifest", "missing_snapshot", "unknown_revision",
    "bad_attachment", "wrong_attachment", "unsealed", "missing_sidecar",
    "missing_archive_id", "bad_source_env", "bool_attachment",
])
def test_pg_restore_monitor_rejects_incomplete_envelope(tmp_path, monkeypatch, defect):
    archive, backup, restore = _pg_restore_evidence(tmp_path, monkeypatch)
    if defect == "legacy":
        restore.pop("verification")
    elif defect == "unknown":
        restore["status"] = "unknown"
    elif defect == "wrong_kind":
        restore["verification"]["kind"] = "sqlite"
    elif defect == "missing_bool":
        restore["verification"].pop("isolation")
    elif defect == "truthy_bool":
        restore["verification"]["binding"] = "true"
    elif defect == "cleanup_failed":
        restore["verification"]["cleanup"] = False
    elif defect == "missing_run":
        restore["verification"].pop("run_id")
    elif defect == "wrong_manifest":
        restore["manifest_sha256"] = "f" * 64
    elif defect == "missing_snapshot":
        backup.pop("postgresql_verification_sha256")
        restore.pop("postgresql_verification_sha256")
    elif defect == "unknown_revision":
        backup["schema_revision"] = restore["schema_revision"] = "unknown"
    elif defect == "bad_attachment":
        backup["attachments"]["bytes"] = -1
    elif defect == "wrong_attachment":
        restore["attachments"] = {**backup["attachments"], "count": 2}
    elif defect == "unsealed":
        backup["encryption"] = "none"
    elif defect == "missing_archive_id":
        backup.pop("archive_id")
        restore.pop("archive_id")
    elif defect == "bad_source_env":
        backup["source_environment"] = ["test"]
    elif defect == "bool_attachment":
        restore["attachments"] = {**backup["attachments"], "count": True}
    _write_pg_restore_evidence(tmp_path, archive, backup, restore)
    if defect == "missing_sidecar":
        archive.with_name(archive.name + ".evidence.json").unlink()

    snapshot = evidence_snapshot(tmp_path, datetime.now(timezone.utc))
    assert snapshot["backup_not_restored"] == 1
    keys = {signal.key for signal in snapshot_signals(snapshot)}
    assert "backup_not_restored" in keys
    if defect != "unknown":
        assert snapshot["restore_mismatch"] == 1
        assert "restore_mismatch" in keys


def test_pg_restore_monitor_accepts_complete_bound_envelope(tmp_path, monkeypatch):
    archive, backup, restore = _pg_restore_evidence(tmp_path, monkeypatch)
    _write_pg_restore_evidence(tmp_path, archive, backup, restore)
    snapshot = evidence_snapshot(tmp_path, datetime.now(timezone.utc))
    assert snapshot["backup_binding"] == "ok"
    assert snapshot["restore_status"] == "ok"
    assert snapshot["restore_mismatch"] == 0
    assert snapshot["backup_not_restored"] == 0


def test_evidence_age_and_state_cooldown_recovery(tmp_path):
    now = datetime.now(timezone.utc)
    archive = tmp_path / "booker-example.tar.gz"
    archive.write_bytes(b"example")
    old = (now - timedelta(days=31)).timestamp()
    os.utime(archive, (old, old))
    snapshot = evidence_snapshot(tmp_path, now)
    keys = {signal.key for signal in snapshot_signals(snapshot)}
    assert {"backup_evidence_missing", "backup_stale", "restore_stale"} <= keys
    invalid_evidence = tmp_path / "invalid-evidence"
    invalid_evidence.mkdir()
    (invalid_evidence / ".ops-backup.json").write_text("{invalid", encoding="utf-8")
    (invalid_evidence / ".ops-restore.json").write_text(
        json.dumps({"kind": "restore", "version": 2, "status": "ok", "at": "invalid"}),
        encoding="utf-8",
    )
    invalid_snapshot = evidence_snapshot(invalid_evidence, now)
    assert invalid_snapshot["backup_status"] == "invalid"
    assert invalid_snapshot["restore_status"] == "invalid"
    invalid_keys = {signal.key for signal in snapshot_signals(invalid_snapshot)}
    assert {"backup_failed", "restore_failed"} <= invalid_keys
    state = tmp_path / "ops-state.json"
    signal = [Signal("backup_stale", "critical", 1)]
    first = run_cycle(signal, state_file=state, now=now)
    second = run_cycle(signal, state_file=state, now=now + timedelta(minutes=1))
    recovered = run_cycle([], state_file=state, now=now + timedelta(minutes=2))
    assert [event["state"] for event in first] == ["firing"]
    assert second == []
    assert [event["state"] for event in recovered] == ["recovered"]
    assert state.stat().st_mode & 0o777 == 0o600


def test_http_alert_stays_active_when_journal_is_unreadable(
    tmp_path, monkeypatch, capsys, SessionLocal,
):
    state = tmp_path / "ops-state.json"
    sink = tmp_path / "alerts.jsonl"
    journal = tmp_path / "http-journal.jsonl"
    monkeypatch.setattr("booker_api.ops_monitor.settings.runtime_env", "test")
    monkeypatch.setattr("booker_api.ops_monitor.settings.ops_http_5xx_threshold", 1)
    monkeypatch.setattr("booker_api.ops_monitor.settings.ops_slow_count_threshold", 1)
    monkeypatch.setattr("booker_api.ops_monitor.settings.ops_alert_transport", "test_file")
    journal.write_text(
        'BOOKER_HTTP_METRIC {"route":"/synthetic","status":503,"latency_ms":9999}\n',
        encoding="utf-8",
    )
    monkeypatch.setattr("booker_api.db.SessionLocal", SessionLocal)
    monkeypatch.setattr("booker_api.main.app", SimpleNamespace(routes=[SimpleNamespace(path="/synthetic")]))
    command = [
        "ops_monitor",
        "--journal-file", str(journal),
        "--backup-dir", str(tmp_path / "missing-backups"),
        "--state-file", str(state),
        "--test-sink", str(sink),
    ]

    def cycle():
        monkeypatch.setattr(sys, "argv", command)
        ops_monitor.main()
        return json.loads(capsys.readouterr().out)

    first = cycle()
    assert first["transitions"] >= 1
    http_keys = {"http_5xx:/synthetic", "http_slow:/synthetic"}
    first_http_events = [
        json.loads(line) for line in sink.read_text().splitlines()
        if json.loads(line)["key"] in http_keys
    ]
    assert {event["key"] for event in first_http_events if event["state"] == "firing"} == http_keys

    journal.unlink()
    unreadable = cycle()
    assert unreadable["transitions"] >= 1
    assert any(json.loads(line)["key"] == "monitor_http_source_failed"
               and json.loads(line)["severity"] == "critical" for line in sink.read_text().splitlines())
    state_after_source_error = json.loads(state.read_text(encoding="utf-8"))
    assert all(state_after_source_error["alerts"][key]["active"] is True for key in http_keys)
    http_events_after_source_error = [
        json.loads(line) for line in sink.read_text().splitlines()
        if json.loads(line)["key"] in http_keys
    ]
    assert {event["state"] for event in http_events_after_source_error} == {"firing"}

    journal.write_text("", encoding="utf-8")
    cleared = cycle()
    events = [json.loads(line) for line in sink.read_text().splitlines()]
    assert cleared["transitions"] >= 1
    assert all(
        sum(event["key"] == key and event["state"] == "recovered" for event in events) == 1
        for key in http_keys
    )
    journal.unlink()
    cycle()
    events = [json.loads(line) for line in sink.read_text().splitlines()]
    assert all(
        sum(event["key"] == key and event["state"] == "recovered" for event in events) == 1
        for key in http_keys
    )


def test_database_alerts_stay_active_when_database_is_unreadable(
    tmp_path, monkeypatch, capsys, SessionLocal,
):
    state = tmp_path / "ops-state.json"
    sink = tmp_path / "alerts.jsonl"
    journal = tmp_path / "http-journal.jsonl"
    monkeypatch.setattr("booker_api.ops_monitor.settings.runtime_env", "test")
    monkeypatch.setattr("booker_api.ops_monitor.settings.ops_alert_transport", "test_file")
    monkeypatch.setattr("booker_api.ops_monitor.settings.ops_http_5xx_threshold", 1)
    monkeypatch.setattr("booker_api.ops_monitor.settings.ops_outbox_backlog_threshold", 1)
    monkeypatch.setattr("booker_api.ops_monitor.settings.ops_expect_reconciliation", True)
    monkeypatch.setattr("booker_api.db.SessionLocal", SessionLocal)
    monkeypatch.setattr("booker_api.main.app", SimpleNamespace(routes=[SimpleNamespace(path="/synthetic")]))
    journal.write_text(
        'BOOKER_HTTP_METRIC {"route":"/synthetic","status":503,"latency_ms":1}\n',
        encoding="utf-8",
    )

    active_snapshot = {
        "outbox_backlog": 1,
        "outbox_oldest_seconds": 0,
        "outbox_repeat_failures": 1,
        "support_email_uncertain": 1,
        "reconciliation_open": 1,
        "reconciliation_failed_runs": 1,
        "reconciliation_last_completed_age_seconds": 0,
        "support_overdue_unanswered": 1,
        "support_without_eligible_staff": 1,
        "support_sla_calendar_unavailable": 1,
    }
    cleared_snapshot = {
        "outbox_backlog": 0,
        "outbox_oldest_seconds": 0,
        "outbox_repeat_failures": 0,
        "support_email_uncertain": 0,
        "reconciliation_open": 0,
        "reconciliation_failed_runs": 0,
        "reconciliation_last_completed_age_seconds": 0,
        "support_overdue_unanswered": 0,
        "support_without_eligible_staff": 0,
        "support_sla_calendar_unavailable": 0,
    }
    snapshots = iter((active_snapshot, SQLAlchemyError("synthetic database unavailable"), cleared_snapshot))

    def database_snapshot_for_cycle(_db, _now):
        snapshot = next(snapshots)
        if isinstance(snapshot, Exception):
            raise snapshot
        return snapshot

    monkeypatch.setattr(ops_monitor, "database_snapshot", database_snapshot_for_cycle)
    command = [
        "ops_monitor",
        "--journal-file", str(journal),
        "--backup-dir", str(tmp_path / "missing-backups"),
        "--state-file", str(state),
        "--test-sink", str(sink),
    ]

    def cycle():
        monkeypatch.setattr(sys, "argv", command)
        ops_monitor.main()
        return json.loads(capsys.readouterr().out)

    first = cycle()
    assert first["transitions"] >= 1
    database_keys = {
        "outbox_backlog",
        "outbox_repeat_failure",
        "support_email_uncertain",
        "reconciliation_mismatch",
        "reconciliation_run_failed",
        "support_overdue_unanswered",
        "support_without_eligible_staff",
        "support_sla_calendar_unavailable",
    }
    http_and_evidence_keys = {
        "http_5xx:/synthetic",
        "backup_evidence_missing",
        "backup_stale",
        "restore_stale",
    }
    first_events = [json.loads(line) for line in sink.read_text().splitlines()]
    assert {event["key"] for event in first_events if event["state"] == "firing"} >= (
        database_keys | http_and_evidence_keys
    )

    database_unavailable = cycle()
    assert database_unavailable["transitions"] == 1
    after_database_failure = [json.loads(line) for line in sink.read_text().splitlines()]
    assert after_database_failure[len(first_events):] == [
        next(event for event in after_database_failure if event["key"] == "monitor_database_failed")
    ]
    state_after_database_failure = json.loads(state.read_text(encoding="utf-8"))["alerts"]
    assert all(state_after_database_failure[key]["active"] is True for key in database_keys)
    assert all(state_after_database_failure[key]["active"] is True for key in http_and_evidence_keys)
    assert "reconciliation_stale" not in state_after_database_failure

    recovered = cycle()
    assert recovered["transitions"] >= 1
    all_events = [json.loads(line) for line in sink.read_text().splitlines()]
    assert all(
        sum(event["key"] == key and event["state"] == "recovered" for event in all_events) == 1
        for key in database_keys
    )
    assert not any(event["key"] == "reconciliation_stale" for event in all_events)


def test_evidence_alerts_stay_active_when_snapshot_is_unreadable(
    tmp_path, monkeypatch, capsys, SessionLocal,
):
    state = tmp_path / "ops-state.json"
    sink = tmp_path / "alerts.jsonl"
    journal = tmp_path / "http-journal.jsonl"
    monkeypatch.setattr("booker_api.ops_monitor.settings.runtime_env", "test")
    monkeypatch.setattr("booker_api.ops_monitor.settings.ops_alert_transport", "test_file")
    monkeypatch.setattr("booker_api.ops_monitor.settings.ops_http_5xx_threshold", 1)
    monkeypatch.setattr("booker_api.ops_monitor.settings.ops_outbox_backlog_threshold", 1)
    monkeypatch.setattr("booker_api.ops_monitor.settings.ops_expect_reconciliation", True)
    monkeypatch.setattr("booker_api.db.SessionLocal", SessionLocal)
    monkeypatch.setattr("booker_api.main.app", SimpleNamespace(routes=[SimpleNamespace(path="/synthetic")]))
    monkeypatch.setattr(
        ops_monitor,
        "database_snapshot",
        lambda _db, _now: {
            "outbox_backlog": 1,
            "outbox_oldest_seconds": 0,
            "outbox_repeat_failures": 0,
            "support_email_uncertain": 0,
            "reconciliation_open": 1,
            "reconciliation_failed_runs": 0,
            "reconciliation_last_completed_age_seconds": 0,
            "support_overdue_unanswered": 0,
            "support_without_eligible_staff": 0,
            "support_sla_calendar_unavailable": 0,
        },
    )
    journal.write_text(
        'BOOKER_HTTP_METRIC {"route":"/synthetic","status":503,"latency_ms":1}\n',
        encoding="utf-8",
    )
    active_evidence = {
        "backup_status": "failed",
        "backup_last_attempt_age_seconds": 0,
        "backup_archive_age_seconds": 0,
        "backup_binding": "mismatch",
        "backup_unbound_archive": 1,
        "db_engine_mismatch": 1,
        "restore_status": "failed",
        "restore_age_seconds": 0,
        "restore_mismatch": 1,
        "backup_not_restored": 1,
    }
    cleared_evidence = {
        "backup_status": "ok",
        "backup_last_attempt_age_seconds": 0,
        "backup_archive_age_seconds": 0,
        "backup_binding": "ok",
        "backup_unbound_archive": 0,
        "db_engine_mismatch": 0,
        "restore_status": "ok",
        "restore_age_seconds": 0,
        "restore_mismatch": 0,
        "backup_not_restored": 0,
    }
    evidence_results = iter((active_evidence, OSError("synthetic evidence read failure"), cleared_evidence))

    def evidence_snapshot_for_cycle(_backup_dir, _now):
        result = next(evidence_results)
        if isinstance(result, Exception):
            raise result
        return result

    monkeypatch.setattr(ops_monitor, "evidence_snapshot", evidence_snapshot_for_cycle)
    command = [
        "ops_monitor",
        "--journal-file", str(journal),
        "--backup-dir", str(tmp_path / "synthetic-backups"),
        "--state-file", str(state),
        "--test-sink", str(sink),
    ]

    def cycle():
        monkeypatch.setattr(sys, "argv", command)
        ops_monitor.main()
        return json.loads(capsys.readouterr().out)

    first = cycle()
    assert first["transitions"] >= 1
    evidence_keys = {
        "backup_failed",
        "backup_archive_mismatch",
        "backup_unbound_archive",
        "db_engine_mismatch",
        "restore_failed",
        "restore_mismatch",
        "backup_not_restored",
    }
    independent_keys = {
        "http_5xx:/synthetic",
        "outbox_backlog",
        "reconciliation_mismatch",
    }
    first_events = [json.loads(line) for line in sink.read_text().splitlines()]
    assert {event["key"] for event in first_events if event["state"] == "firing"} >= (
        evidence_keys | independent_keys
    )

    evidence_unavailable = cycle()
    assert evidence_unavailable["transitions"] == 1
    after_evidence_failure = [json.loads(line) for line in sink.read_text().splitlines()]
    assert after_evidence_failure[len(first_events):] == [
        next(event for event in after_evidence_failure if event["key"] == "monitor_backup_source_failed")
    ]
    state_after_evidence_failure = json.loads(state.read_text(encoding="utf-8"))["alerts"]
    assert all(state_after_evidence_failure[key]["active"] is True for key in evidence_keys)
    assert all(state_after_evidence_failure[key]["active"] is True for key in independent_keys)
    assert "backup_stale" not in state_after_evidence_failure
    assert "restore_stale" not in state_after_evidence_failure

    recovered = cycle()
    assert recovered["transitions"] >= 1
    all_events = [json.loads(line) for line in sink.read_text().splitlines()]
    assert all(
        sum(event["key"] == key and event["state"] == "recovered" for event in all_events) == 1
        for key in evidence_keys
    )
    assert not any(event["key"] in {"backup_stale", "restore_stale"} for event in all_events)


def test_test_sink_is_local_only_and_no_public_ops_route(client, tmp_path, monkeypatch):
    now = datetime.now(timezone.utc)
    sink = tmp_path / "alerts.jsonl"
    events = run_cycle(
        [Signal("outbox_backlog", "warning", 50)],
        state_file=tmp_path / "state.json", now=now,
        transport="test_file", test_sink=sink,
    )
    assert len(events) == 1
    assert json.loads(sink.read_text().splitlines()[0])["key"] == "outbox_backlog"
    assert sink.stat().st_mode & 0o777 == 0o600
    monkeypatch.setattr("booker_api.ops_monitor.settings.runtime_env", "production")
    try:
        import pytest

        with pytest.raises(ValueError, match="production alert transport"):
            run_cycle([], state_file=tmp_path / "production.json", now=now,
                      transport="test_file", test_sink=sink)
    finally:
        monkeypatch.setattr("booker_api.ops_monitor.settings.runtime_env", "local")
    assert client.get("/ops/metrics").status_code == 404


def test_failed_backup_wrapper_records_private_failure(tmp_path):
    root = Path(__file__).resolve().parents[3]
    backup_dir = tmp_path / "backups"
    result = subprocess.run(
        [str(root / "infra" / "run-booker-ops-backup.sh")],
        env={
            **os.environ,
            "BOOKER_BACKUP_DIR": str(backup_dir),
            "BOOKER_DATABASE_URL": "sqlite:////tmp/booker-nonexistent.db",
            "BOOKER_BACKUP_FORMAT": "sealed",
            "BOOKER_BACKUP_KEY_FILE": "",
        },
        capture_output=True, text=True, check=False,
    )
    assert result.returncode != 0
    marker = backup_dir / ".ops-backup.json"
    assert json.loads(marker.read_text())["status"] == "failed"
    assert marker.stat().st_mode & 0o777 == 0o600
    assert "booker-nonexistent" not in marker.read_text()


def test_service_inactive_alert_stays_active_when_systemctl_unavailable(
    tmp_path, monkeypatch, capsys, SessionLocal
):
    state = tmp_path / "ops-state.json"
    sink = tmp_path / "alerts.jsonl"
    monkeypatch.setattr(ops_monitor.settings, "runtime_env", "test")
    monkeypatch.setattr(ops_monitor.settings, "ops_alert_transport", "test_file")
    monkeypatch.setattr("booker_api.db.SessionLocal", SessionLocal)
    monkeypatch.setattr("booker_api.main.app", SimpleNamespace(routes=[]))
    monkeypatch.setattr(ops_monitor, "_journal_lines", lambda _now: [])
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "ops_monitor",
            "--backup-dir",
            str(tmp_path / "missing-backups"),
            "--state-file",
            str(state),
            "--test-sink",
            str(sink),
        ],
    )
    results = iter(
        [
            SimpleNamespace(returncode=3),
            subprocess.TimeoutExpired("systemctl", 5),
            OSError("synthetic systemctl unavailable"),
            SimpleNamespace(returncode=0),
        ]
    )

    def systemctl_stub(command, **kwargs):
        assert command == ["systemctl", "is-active", "--quiet", "booker-api.service"]
        assert kwargs == {"check": False, "timeout": 5}
        result = next(results)
        if isinstance(result, Exception):
            raise result
        return result

    monkeypatch.setattr(ops_monitor.subprocess, "run", systemctl_stub)

    def cycle():
        ops_monitor.main()
        return json.loads(capsys.readouterr().out)

    assert cycle()["transitions"] >= 1
    assert json.loads(state.read_text())["alerts"]["api_service_inactive"]["active"]

    for _ in range(2):
        cycle()
        events = [json.loads(line) for line in sink.read_text().splitlines()]
        assert any(
            event["key"] == "monitor_service_source_failed"
            and event["state"] == "firing"
            for event in events
        )
        assert json.loads(state.read_text())["alerts"]["api_service_inactive"]["active"]
        assert not any(
            event["key"] == "api_service_inactive" and event["state"] == "recovered"
            for event in events
        )

    cycle()
    events = [json.loads(line) for line in sink.read_text().splitlines()]
    assert (
        sum(
            event["key"] == "api_service_inactive" and event["state"] == "recovered"
            for event in events
        )
        == 1
    )
