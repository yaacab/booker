from datetime import timedelta

from booker_api.models import Conversation, ConversationReadState, Message, Request
from booker_api.security import now
from tests.conftest import auth_header, register
from tests.test_offers import setup_negotiation


def test_exact_inbox_request_survives_recent_limit_without_widening_scope(client, SessionLocal):
    ctx = setup_negotiation(client)
    customer_org, supplier_org = ctx["cust_org"]["id"], ctx["artist_org"]["id"]
    ch, sh = auth_header(ctx["customer"]["token"]), auth_header(ctx["owner"]["token"])
    outsider = register(client, "exact-inbox-outside@booker.test", "Посторонний")
    viewer = register(client, "exact-inbox-viewer@booker.test", "Наблюдатель")
    oh, vh = auth_header(outsider["token"]), auth_header(viewer["token"])
    third = client.post(
        "/orgs", json={"name": "Чужая организация", "kind": "customer"}, headers=oh
    ).json()["id"]
    for org, owner_headers in ((supplier_org, sh), (third, oh)):
        added = client.post(
            f"/orgs/{org}/members",
            json={"user_id": viewer["user_id"], "role": "viewer"},
            headers=owner_headers,
        )
        assert added.status_code == 200

    def scope(headers, org):
        return {**headers, "X-Booker-Org": org}

    # An actual pre-offer request for the published supplier on a different slot.
    start = (now() + timedelta(days=20)).replace(microsecond=0)
    slot = client.post(
        "/slots",
        json={
            "resource_type": "artist",
            "resource_id": ctx["artist"]["id"],
            "starts_at": start.isoformat(),
            "ends_at": (start + timedelta(hours=3)).isoformat(),
        },
        headers=scope(sh, supplier_org),
    )
    assert slot.status_code == 200, slot.text
    event = client.post(
        "/events",
        json={
            "organization_id": customer_org, "title": "Старая синтетическая заявка",
            "event_date": start.isoformat(), "requirements": [{"category_code": "dj", "qty": 1}],
        },
        headers=scope(ch, customer_org),
    ).json()
    req = client.post(
        f"/events/{event['id']}/requests",
        json={
            "resource_type": "artist", "resource_id": ctx["artist"]["id"],
            "requirement_id": event["requirements"][0]["id"],
        },
        headers=scope(ch, customer_org),
    )
    assert req.status_code == 200, req.text
    request_id = req.json()["id"]
    sent = client.post(
        f"/requests/{request_id}/messages",
        json={"body": "Старое сообщение", "idempotency_key": "old-inbox-request"},
        headers=scope(ch, customer_org),
    )
    assert sent.status_code == 200
    initial = client.get(
        "/messages/inbox", headers=scope(sh, supplier_org)
    ).json()["items"]
    target = next(row for row in initial if row["request_id"] == request_id)
    assert target["booking_id"] is None and target["can_write"] is True

    # Seed newer isolated synthetic conversation records directly, avoiding rate
    # limits and notifications during bulk fixture construction. Actual target
    # above and subsequent offer/message authorization use the real endpoints.
    with SessionLocal() as db:
        for i in range(51):
            newer = Request(
                event_id=event["id"], resource_type="artist",
                resource_id=ctx["artist"]["id"], supplier_org_id=supplier_org,
            )
            db.add(newer)
            db.flush()
            conversation = Conversation(
                request_id=newer.id, customer_org_id=customer_org,
                supplier_org_id=supplier_org, customer_name_snapshot="Заказчик",
                supplier_name_snapshot="Артист",
            )
            db.add(conversation)
            db.flush()
            received = now() + timedelta(minutes=i + 1)
            db.add(Message(
                conversation_id=conversation.id, kind="system", body=f"Новее {i}",
                created_at=received, received_at=received,
            ))
        db.commit()
        before_receipts = db.query(ConversationReadState).count()
        before_messages = db.query(Message).count()
    default = client.get("/messages/inbox", headers=scope(sh, supplier_org)).json()["items"]
    assert len(default) == 50
    assert request_id not in {row["request_id"] for row in default}

    def exact(headers, target_id=request_id):
        return client.get("/messages/inbox", params={"request_id": target_id}, headers=headers)

    old = exact(scope(sh, supplier_org))
    assert old.status_code == 200, old.text
    assert old.json() == {"items": [target]}
    assert old.headers["Cache-Control"] == "private, no-store"
    assert {"authorization", "x-booker-org"} <= {
        part.strip().lower() for part in old.headers["Vary"].split(",")
    }
    customer = exact(scope(ch, customer_org)).json()["items"]
    assert len(customer) == 1
    assert customer[0]["conversation_id"] == target["conversation_id"]
    assert customer[0]["viewer_side"] == "customer"
    view = exact(scope(vh, supplier_org)).json()["items"]
    assert len(view) == 1
    assert view[0]["conversation_id"] == target["conversation_id"]
    assert view[0]["can_write"] is False
    assert exact(scope(vh, third)).json() == {"items": []}
    assert exact(scope(oh, third)).json() == {"items": []}
    denied = exact(scope(oh, supplier_org))
    assert denied.status_code == 403
    assert denied.headers["Cache-Control"] == "private, no-store"
    assert exact(scope(sh, supplier_org), "missing-id").json() == {"items": []}
    for malformed in ("", "x" * 37, "bad/id", " bad-id"):
        assert exact(scope(sh, supplier_org), malformed).json() == {"items": []}
    duplicate = client.get(
        "/messages/inbox", params=[("request_id", request_id), ("request_id", "missing-id")],
        headers=scope(sh, supplier_org),
    )
    assert duplicate.json() == {"items": []}
    assert client.get(
        "/messages/inbox", headers=scope(sh, supplier_org)
    ).json()["items"] == default
    with SessionLocal() as db:
        assert db.query(ConversationReadState).count() == before_receipts
        assert db.query(Message).count() == before_messages

    offer = client.post(
        f"/requests/{request_id}/offers",
        json={"honorarium_rub": 60000, "slot_id": slot.json()["id"]},
        headers=scope(sh, supplier_org),
    )
    assert offer.status_code == 200, offer.text
    booking = offer.json()["booking_id"]
    after = exact(scope(sh, supplier_org)).json()["items"]
    assert len(after) == 1
    assert after[0]["conversation_id"] == target["conversation_id"]
    assert after[0]["booking_id"] == booking
    assert after[0]["deal_path"] == f"/deals/{booking}"
    assert after[0]["request_status"] == "Negotiation"
    assert exact(scope(vh, supplier_org)).json()["items"][0]["can_write"] is False
    assert exact(scope(vh, third)).json() == {"items": []}


def test_exact_inbox_retains_legacy_booking_association(client, SessionLocal):
    ctx = setup_negotiation(client)
    target_id = ctx["request"]["id"]
    headers = {**auth_header(ctx["owner"]["token"]), "X-Booker-Org": ctx["artist_org"]["id"]}
    with SessionLocal() as db:
        conversation = db.query(Conversation).filter_by(request_id=target_id).one()
        conversation.request_id = None
        db.commit()
    default = client.get("/messages/inbox", headers=headers).json()["items"]
    assert len(default) == 1
    assert default[0]["request_id"] == target_id
    exact = client.get("/messages/inbox", params={"request_id": target_id}, headers=headers)
    assert exact.status_code == 200
    assert exact.json() == {"items": default}
    missing = client.get("/messages/inbox", params={"request_id": "unrelated"}, headers=headers)
    assert missing.json() == {"items": []}


def test_exact_inbox_fails_closed_for_ambiguous_legacy_rows(client, SessionLocal):
    ctx = setup_negotiation(client)
    target_id = ctx["request"]["id"]
    supplier_org = ctx["artist_org"]["id"]
    headers = {**auth_header(ctx["owner"]["token"]), "X-Booker-Org": supplier_org}
    with SessionLocal() as db:
        legacy = db.query(Conversation).filter_by(request_id=target_id).one()
        legacy.request_id = None
        db.flush()
        db.add(Conversation(
            request_id=target_id, customer_org_id=ctx["cust_org"]["id"],
            supplier_org_id=supplier_org, customer_name_snapshot="Заказчик",
            supplier_name_snapshot="Артист",
        ))
        db.commit()
    # Simulate inconsistent historical data without choosing one row by guesswork.
    default = client.get("/messages/inbox", headers=headers).json()["items"]
    assert len(default) == 2
    exact = client.get("/messages/inbox", params={"request_id": target_id}, headers=headers)
    assert exact.status_code == 200
    assert exact.json() == {"items": []}
