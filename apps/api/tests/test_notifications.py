from datetime import timedelta

import pytest

from booker_api.config import settings
from booker_api.notifications import (
    Channel,
    Notification,
    NotificationMisconfiguredError,
    notify,
    on_offer_created,
    on_request_created,
)
from booker_api.notifications.registry import transport_for
from booker_api.notifications.transports.dev import DevTransport
from booker_api.notifications.transports.disabled import DisabledTransport
from booker_api.security import now
from tests.conftest import auth_header, publish_artist, register


def test_notification_inbox_is_private(client, SessionLocal):
    from booker_api.models import AuditLog

    recipient = register(client, "inbox-private-recipient@booker.test")
    outsider = register(client, "inbox-private-outsider@booker.test")
    with SessionLocal() as db:
        db.add(
            AuditLog(
                action="notification.in_app",
                entity_type="test",
                entity_id="private-inbox",
                payload='{"recipient_user_id": "' + recipient["user_id"] + '", "body": "PRIVATE_INBOX_BODY"}',
            )
        )
        db.commit()
    assert client.get("/notifications").status_code == 401
    denied = client.get("/notifications", headers=auth_header(outsider["token"]))
    assert denied.status_code == 200
    assert "PRIVATE_INBOX_BODY" not in denied.text
    allowed = client.get("/notifications", headers=auth_header(recipient["token"]))
    assert allowed.status_code == 200
    assert "PRIVATE_INBOX_BODY" in allowed.text


def test_notification_inbox_is_recipient_indexed_and_does_not_persist_secret_body(
    client, SessionLocal, monkeypatch,
):
    from booker_api.models import AuditLog, UserNotification

    recipient = register(client, "indexed-recipient@booker.test")
    outsider = register(client, "indexed-outsider@booker.test")
    monkeypatch.setattr(settings, "in_app_provider", "audit")
    with SessionLocal() as db:
        notify(
            db,
            actor_user_id=None,
            notifications=[Notification(
                channel=Channel.IN_APP,
                template="offer.created",
                recipient_user_id=recipient["user_id"],
                subject="Private offer subject",
                body="SECRET_BODY_MUST_NOT_PERSIST_654321",
                entity_type="offer",
                entity_id="indexed-offer",
            )],
        )
        db.add(AuditLog(
            action="notification.in_app", entity_type="test",
            entity_id="legacy-own",
            payload='{"recipient_user_id": "' + recipient["user_id"] + '", '
                    '"template": "legacy.notice"}',
        ))
        for index in range(40):
            db.add(AuditLog(
                action="notification.in_app", entity_type="test",
                entity_id=f"other-{index}",
                payload='{"recipient_user_id": "' + outsider["user_id"] + '"}',
            ))
        db.commit()
        notices = db.query(UserNotification).filter_by(
            recipient_user_id=recipient["user_id"]
        ).all()
        assert len(notices) == 1
        assert notices[0].template == "offer.created"
        assert "SECRET_BODY_MUST_NOT_PERSIST" not in str(notices[0].__dict__)
        assert "SECRET_BODY_MUST_NOT_PERSIST" not in " ".join(
            row.payload for row in db.query(AuditLog).all()
        )

    response = client.get("/notifications", headers=auth_header(recipient["token"]))
    assert response.status_code == 200
    assert any(item["entity_id"] == "indexed-offer" for item in response.json()["items"])
    assert any(item["entity_id"] == "legacy-own" for item in response.json()["items"])
    assert "SECRET_BODY_MUST_NOT_PERSIST" not in response.text
    denied = client.get("/notifications", headers=auth_header(outsider["token"]))
    assert "indexed-offer" not in denied.text


def test_security_notice_outbox_commits_atomically_without_auth_secret(
    client, SessionLocal, monkeypatch,
):
    from booker_api.models import EmailOutbox, User, UserNotification
    from booker_api.notifications.security import queue_security_notice

    account = register(client, "security-notice@booker.test")
    monkeypatch.setattr(settings, "email_provider", "smtp")
    with SessionLocal() as db:
        user = db.get(User, account["user_id"])
        queue_security_notice(
            db, recipient=user, template="security.totp_enabled",
            actor_user_id=user.id,
        )
        db.rollback()
    with SessionLocal() as db:
        assert db.query(UserNotification).filter_by(
            recipient_user_id=account["user_id"]
        ).count() == 0
        assert db.query(EmailOutbox).filter_by(
            template="security.totp_enabled"
        ).count() == 0
        user = db.get(User, account["user_id"])
        notice_id = queue_security_notice(
            db, recipient=user, template="security.totp_enabled",
            actor_user_id=user.id,
        )
        db.commit()
    with SessionLocal() as db:
        notice = db.get(UserNotification, notice_id)
        outbox = db.query(EmailOutbox).filter_by(
            template="security.totp_enabled"
        ).one()
        assert notice.recipient_user_id == account["user_id"]
        assert outbox.status == "pending"
        assert "secret" not in outbox.body.lower()
        assert "654321" not in outbox.body
    response = client.get("/notifications", headers=auth_header(account["token"]))
    assert response.status_code == 200
    assert any(item["id"] == notice_id for item in response.json()["items"])


@pytest.mark.parametrize("provider", ["disabled", "dev", "smtp"])
def test_security_event_matrix_binds_recipient_and_queues_only_static_copy(
    client, SessionLocal, monkeypatch, provider,
):
    import json

    from booker_api.models import AuditLog, EmailOutbox, User, UserNotification
    from booker_api.notifications.inbox import NOTICE_COPY
    from booker_api.notifications.security import queue_security_notice

    templates = {
        "security.identity_linked", "security.identity_unlinked",
        "security.session_revoked", "security.sessions_revoked",
        "security.totp_enabled", "security.totp_rotated", "security.totp_recovered",
        "security.recovery_codes_regenerated", "security.password_reset",
    }
    assert templates == {key for key in NOTICE_COPY if key.startswith("security.")}
    target = register(client, "matrix-target@booker.test")
    actor = register(client, "matrix-actor@booker.test")
    monkeypatch.setattr(settings, "email_provider", provider)

    def no_network(*args, **kwargs):
        pytest.fail("Security event queue must not attempt SMTP delivery")

    monkeypatch.setattr("smtplib.SMTP", no_network)
    with SessionLocal() as db:
        recipient = db.get(User, target["user_id"])
        for template in sorted(templates):
            queue_security_notice(
                db, recipient=recipient, template=template, actor_user_id=actor["user_id"],
            )
        with pytest.raises(ValueError, match="Unknown security notice template"):
            queue_security_notice(
                db, recipient=recipient, template="offer.created", actor_user_id=actor["user_id"],
            )
        db.commit()
        notices = db.query(UserNotification).filter_by(recipient_user_id=recipient.id).all()
        assert len(notices) == len(templates)
        assert {notice.template for notice in notices} == templates
        assert db.query(UserNotification).filter_by(recipient_user_id=actor["user_id"]).count() == 0
        outbox = db.query(EmailOutbox).filter(EmailOutbox.template.in_(templates)).all()
        assert len(outbox) == (len(templates) if provider == "smtp" else 0)
        for row in outbox:
            assert row.recipient_email == recipient.email
            assert row.status == "pending" and row.attempts == 0
            assert (row.subject, row.body) == NOTICE_COPY[row.template]
        if outbox:
            assert {row.entity_id for row in outbox} == {notice.entity_id for notice in notices}
            assert len({row.idempotency_key for row in outbox}) == len(templates)
        audit_rows = db.query(AuditLog).filter_by(action="security.notice.queued").all()
        assert len(audit_rows) == len(templates)
        for row in audit_rows:
            assert row.actor_user_id == actor["user_id"]
            assert row.entity_id == recipient.id
            assert set(json.loads(row.payload)) == {"template", "notice_id", "email_outbox_queued"}

    own = client.get("/notifications", headers=auth_header(target["token"]))
    other = client.get("/notifications", headers=auth_header(actor["token"]))
    assert own.status_code == other.status_code == 200
    own_notices = [item for item in own.json()["items"] if item.get("template") in templates]
    assert {item["template"] for item in own_notices} == templates
    for item in own_notices:
        assert (item["subject"], item["body"]) == NOTICE_COPY[item["template"]]
    assert not any(item.get("template") in templates for item in other.json()["items"])


def test_security_notice_without_email_keeps_private_inbox_and_skips_email(
    client, SessionLocal, monkeypatch,
):
    from booker_api.models import EmailOutbox, User, UserNotification
    from booker_api.notifications.security import queue_security_notice

    account = register(client, "future-external@booker.test")
    monkeypatch.setattr(settings, "email_provider", "smtp")
    # Existing schema still requires email; emulate the future optional field
    # without changing the persisted legacy account in this preparatory slice.
    external_only = User(id=account["user_id"], email=None)
    with SessionLocal() as db:
        notice_id = queue_security_notice(
            db, recipient=external_only, template="security.totp_enabled",
            actor_user_id=external_only.id,
        )
        db.commit()
        assert db.get(UserNotification, notice_id).recipient_user_id == external_only.id
        assert db.query(EmailOutbox).filter_by(template="security.totp_enabled").count() == 0


def test_dev_in_app_body_is_private_and_not_persisted_in_audit(client, SessionLocal):
    from booker_api.models import AuditLog

    recipient = register(client, "dev-inbox-recipient@booker.test")
    outsider = register(client, "dev-inbox-outsider@booker.test")
    with SessionLocal() as db:
        notify(
            db,
            actor_user_id=None,
            notifications=[
                Notification(
                    channel=Channel.IN_APP,
                    template="contract.otp",
                    recipient_user_id=recipient["user_id"],
                    subject="Private code",
                    body="CODE_ONLY_IN_PROCESS_MEMORY_654321",
                    entity_type="contract",
                    entity_id="contract-dev-inbox",
                    metadata={"expires_at": (now() + timedelta(minutes=15)).isoformat()},
                )
            ],
        )
        db.commit()
        row = db.query(AuditLog).filter_by(entity_id="contract-dev-inbox").one()
        assert "654321" not in row.payload
        assert "CODE_ONLY_IN_PROCESS_MEMORY" not in row.payload

    allowed = client.get("/notifications", headers=auth_header(recipient["token"]))
    denied = client.get("/notifications", headers=auth_header(outsider["token"]))
    assert "CODE_ONLY_IN_PROCESS_MEMORY_654321" in allowed.text
    assert "CODE_ONLY_IN_PROCESS_MEMORY_654321" not in denied.text


def test_disabled_transports_do_not_send_or_audit(client, SessionLocal, monkeypatch):
    monkeypatch.setattr(settings, "email_provider", "disabled")
    monkeypatch.setattr(settings, "sms_provider", "disabled")
    monkeypatch.setattr(settings, "push_provider", "disabled")
    monkeypatch.setattr(settings, "in_app_provider", "disabled")

    db = SessionLocal()
    try:
        results = notify(
            db,
            actor_user_id=None,
            notifications=[
                Notification(
                    channel=Channel.EMAIL,
                    template="test.email",
                    recipient_email="a@booker.test",
                    entity_id="n1",
                ),
                Notification(
                    channel=Channel.SMS,
                    template="test.sms",
                    recipient_phone="+79000000000",
                    entity_id="n2",
                ),
            ],
        )
        db.commit()
    finally:
        db.close()

    assert results == [
        {"channel": "email", "status": "disabled", "sent": False, "provider": "disabled"},
        {"channel": "sms", "status": "disabled", "sent": False, "provider": "disabled"},
    ]

    from booker_api.models import AuditLog

    db = client.app.state.SessionLocal()
    try:
        rows = db.query(AuditLog).filter(AuditLog.action.like("notification.%")).all()
        assert rows == []
    finally:
        db.close()


def test_dev_transport_logs_to_audit(client, SessionLocal, monkeypatch):
    monkeypatch.setattr(settings, "email_provider", "dev")
    monkeypatch.setattr(settings, "in_app_provider", "dev")

    db = SessionLocal()
    try:
        results = notify(
            db,
            actor_user_id="actor-1",
            notifications=[
                Notification(
                    channel=Channel.EMAIL,
                    template="request.created",
                    recipient_user_id="user-1",
                    recipient_email="supplier@booker.test",
                    subject="Новая заявка",
                    body="Тест",
                    entity_type="request",
                    entity_id="req-1",
                ),
                Notification(
                    channel=Channel.IN_APP,
                    template="request.created",
                    recipient_user_id="user-1",
                    subject="Новая заявка",
                    body="Тест",
                    entity_type="request",
                    entity_id="req-1",
                ),
            ],
        )
        db.commit()
    finally:
        db.close()

    assert all(r["status"] == "logged" and r["sent"] is False for r in results)

    from booker_api.models import AuditLog

    db = SessionLocal()
    try:
        rows = (
            db.query(AuditLog)
            .filter(AuditLog.action.in_(["notification.email", "notification.in_app"]))
            .order_by(AuditLog.action)
            .all()
        )
        assert len(rows) == 2
        email_row = next(r for r in rows if r.action == "notification.email")
        assert email_row.entity_type == "request"
        assert email_row.entity_id == "req-1"
        assert email_row.actor_user_id == "actor-1"
    finally:
        db.close()


def test_unknown_provider_is_fail_closed(monkeypatch):
    monkeypatch.setattr(settings, "email_provider", "sendgrid")
    with pytest.raises(NotificationMisconfiguredError, match="sendgrid"):
        transport_for(Channel.EMAIL)


def test_transport_registry_defaults():
    assert isinstance(transport_for(Channel.EMAIL), DisabledTransport)
    assert isinstance(transport_for(Channel.SMS), DisabledTransport)
    assert isinstance(transport_for(Channel.PUSH), DisabledTransport)
    assert isinstance(transport_for(Channel.IN_APP), DevTransport)


def test_request_created_hook_logs_in_app_only_by_default(client):
    customer = register(client, "notify-cust@booker.test", "Клиент")
    owner = register(client, "notify-owner@booker.test", "Артист")
    cust_org = client.post(
        "/orgs",
        json={"name": "Заказчик", "kind": "customer"},
        headers=auth_header(customer["token"]),
    ).json()
    artist_org = client.post(
        "/orgs",
        json={"name": "Шоу", "kind": "artist"},
        headers=auth_header(owner["token"]),
    ).json()
    artist = client.post(
        "/artists",
        json={"organization_id": artist_org["id"], "name": "DJ Notify", "category": "dj"},
        headers=auth_header(owner["token"]),
    ).json()
    starts = (now() + timedelta(days=45)).replace(microsecond=0)
    slot = client.post(
        "/slots",
        json={
            "resource_type": "artist",
            "resource_id": artist["id"],
            "starts_at": starts.isoformat(),
            "ends_at": (starts + timedelta(hours=4)).isoformat(),
        },
        headers=auth_header(owner["token"]),
    )
    assert slot.status_code == 200, slot.text
    publish_artist(client, owner, artist["id"])
    event = client.post(
        "/events",
        json={
            "organization_id": cust_org["id"],
            "title": "Свадьба",
            "event_date": starts.isoformat(),
            "guest_count": 80,
        },
        headers=auth_header(customer["token"]),
    ).json()
    res = client.post(
        f"/events/{event['id']}/requests",
        json={"resource_type": "artist", "resource_id": artist["id"]},
        headers=auth_header(customer["token"]),
    )
    assert res.status_code == 200

    from booker_api.models import AuditLog

    db = client.app.state.SessionLocal()
    try:
        email_rows = db.query(AuditLog).filter(AuditLog.action == "notification.email").all()
        in_app_rows = db.query(AuditLog).filter(AuditLog.action == "notification.in_app").all()
        assert email_rows == []
        assert len(in_app_rows) == 1
        assert in_app_rows[0].entity_type == "request"
    finally:
        db.close()


def test_offer_created_hook_notifies_customer_org(client):
    customer = register(client, "notify-off-c@booker.test", "Клиент")
    owner = register(client, "notify-off-o@booker.test", "Артист")
    cust_org = client.post(
        "/orgs",
        json={"name": "Заказчик", "kind": "customer"},
        headers=auth_header(customer["token"]),
    ).json()
    artist_org = client.post(
        "/orgs",
        json={"name": "Шоу", "kind": "artist"},
        headers=auth_header(owner["token"]),
    ).json()
    artist = client.post(
        "/artists",
        json={"organization_id": artist_org["id"], "name": "DJ Offer", "category": "dj"},
        headers=auth_header(owner["token"]),
    ).json()
    starts = (now() + timedelta(days=45)).replace(microsecond=0)
    slot = client.post(
        "/slots",
        json={
            "resource_type": "artist",
            "resource_id": artist["id"],
            "starts_at": starts.isoformat(),
            "ends_at": (starts + timedelta(hours=4)).isoformat(),
        },
        headers=auth_header(owner["token"]),
    ).json()
    publish_artist(client, owner, artist["id"])
    event = client.post(
        "/events",
        json={
            "organization_id": cust_org["id"],
            "title": "Корпоратив",
            "event_date": starts.isoformat(),
            "guest_count": 80,
        },
        headers=auth_header(customer["token"]),
    ).json()
    req = client.post(
        f"/events/{event['id']}/requests",
        json={"resource_type": "artist", "resource_id": artist["id"]},
        headers=auth_header(customer["token"]),
    ).json()
    offer = client.post(
        f"/requests/{req['id']}/offers",
        json={"honorarium_rub": 100000, "slot_id": slot["id"]},
        headers=auth_header(owner["token"]),
    )
    assert offer.status_code == 200

    from booker_api.models import AuditLog

    db = client.app.state.SessionLocal()
    try:
        rows = (
            db.query(AuditLog)
            .filter(AuditLog.action == "notification.in_app", AuditLog.entity_type == "offer")
            .all()
        )
        assert len(rows) == 1
    finally:
        db.close()


def test_service_helpers_return_delivery_results(client, SessionLocal):
    customer = register(client, "notify-svc-c@booker.test", "Клиент")
    owner = register(client, "notify-svc-o@booker.test", "Артист")
    cust_org = client.post(
        "/orgs",
        json={"name": "Заказчик", "kind": "customer"},
        headers=auth_header(customer["token"]),
    ).json()
    artist_org = client.post(
        "/orgs",
        json={"name": "Шоу", "kind": "artist"},
        headers=auth_header(owner["token"]),
    ).json()

    db = SessionLocal()
    try:
        request_results = on_request_created(
            db,
            actor_user_id=customer["user_id"],
            request_id="req-svc",
            supplier_org_id=artist_org["id"],
            event_title="Тест",
        )
        offer_results = on_offer_created(
            db,
            actor_user_id=owner["user_id"],
            offer_id="offer-svc",
            customer_org_id=cust_org["id"],
            event_title="Тест",
        )
        db.commit()
    finally:
        db.close()

    assert request_results == [
        {"channel": "in_app", "status": "logged", "sent": False, "provider": "dev"},
        {"channel": "email", "status": "disabled", "sent": False, "provider": "disabled"},
    ]
    assert offer_results == [
        {"channel": "in_app", "status": "logged", "sent": False, "provider": "dev"},
        {"channel": "email", "status": "disabled", "sent": False, "provider": "disabled"},
    ]


@pytest.mark.parametrize("event_kind", ["request", "offer"])
def test_service_event_replay_retries_only_failed_recipient_and_keeps_inbox_private(
    client, SessionLocal, monkeypatch, event_kind,
):
    from collections import Counter

    from booker_api.models import AuditLog, EmailOutbox, TeamMember, UserNotification
    from booker_api.notifications.inbox import NOTICE_COPY

    owner = register(client, "service-matrix-owner@booker.test")
    teammate = register(client, "service-matrix-teammate@booker.test")
    outsider = register(client, "service-matrix-outsider@booker.test")
    org = client.post(
        "/orgs", json={"name": "Matrix", "kind": "artist" if event_kind == "request" else "customer"},
        headers=auth_header(owner["token"]),
    )
    assert org.status_code == 200
    org_id = org.json()["id"]
    with SessionLocal() as db:
        db.add(TeamMember(user_id=teammate["user_id"], organization_id=org_id, role="manager"))
        db.commit()

    monkeypatch.setattr(settings, "in_app_provider", "audit")
    monkeypatch.setattr(settings, "email_provider", "smtp")
    monkeypatch.setattr(settings, "email_smtp_host", "unused.invalid")
    title = "PRIVATE_SYNTHETIC_EVENT_TITLE"
    template = f"{event_kind}.created"
    entity_id = f"service-matrix-{event_kind}"
    delivery_calls = Counter()

    def no_network(*args, **kwargs):
        pytest.fail("Unexpected SMTP connection in synthetic transport test")

    def fake_deliver(row):
        delivery_calls[row.recipient_email] += 1
        if row.recipient_email == "service-matrix-teammate@booker.test" and delivery_calls[row.recipient_email] == 1:
            return False, "synthetic failure"
        return True, "sent"

    monkeypatch.setattr("smtplib.SMTP", no_network)
    monkeypatch.setattr("booker_api.notifications.transports.smtp._deliver", fake_deliver)
    expected_emails = {"service-matrix-owner@booker.test", "service-matrix-teammate@booker.test"}
    expected_statuses = [
        {"sent": 1, "error:synthetic failure": 1},
        {"sent": 1, "already_sent": 1},
        {"already_sent": 2},
    ]
    for expected in expected_statuses:
        with SessionLocal() as db:
            if event_kind == "request":
                results = on_request_created(
                    db, actor_user_id=outsider["user_id"], request_id=entity_id,
                    supplier_org_id=org_id, event_title=title,
                )
            else:
                results = on_offer_created(
                    db, actor_user_id=outsider["user_id"], offer_id=entity_id,
                    customer_org_id=org_id, event_title=title,
                )
            assert Counter(row["channel"] for row in results) == {"in_app": 2, "email": 2}
            assert Counter(row["status"] for row in results if row["channel"] == "email") == expected
            db.commit()

    assert delivery_calls == {
        "service-matrix-owner@booker.test": 1,
        "service-matrix-teammate@booker.test": 2,
    }
    with SessionLocal() as db:
        queued = db.query(EmailOutbox).filter_by(template=template, entity_id=entity_id).all()
        assert len(queued) == 2
        assert {row.recipient_email for row in queued} == expected_emails
        assert len({row.idempotency_key for row in queued}) == 2
        assert all(row.status == "sent" and row.attempts == delivery_calls[row.recipient_email] for row in queued)
        notices = db.query(UserNotification).filter_by(template=template, entity_id=entity_id).all()
        assert len(notices) == 2
        assert {row.recipient_user_id for row in notices} == {owner["user_id"], teammate["user_id"]}
        audit_rows = db.query(AuditLog).filter_by(entity_id=entity_id).all()
        assert audit_rows
        assert all(title not in row.payload for row in audit_rows)
        assert all(email not in row.payload for row in audit_rows for email in expected_emails)

    for account in (owner, teammate, outsider):
        inbox = client.get("/notifications", headers=auth_header(account["token"]))
        assert inbox.status_code == 200
        matching = [item for item in inbox.json()["items"] if item.get("entity_id") == entity_id]
        if account is outsider:
            assert matching == []
        else:
            assert len(matching) == 1
            assert (matching[0]["subject"], matching[0]["body"]) == NOTICE_COPY[template]
        assert title not in inbox.text
