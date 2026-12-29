from datetime import timedelta

from booker_api.security import now
from tests.conftest import auth_header, publish_artist, register


def test_request_conversation_requires_confirmed_workspace_before_and_after_offer(client):
    customer = register(client, "scope-chat-customer@booker.test", "Заказчик")
    supplier = register(client, "scope-chat-supplier@booker.test", "Артист")
    dual = register(client, "scope-chat-dual@booker.test", "Две роли")
    outsider = register(client, "scope-chat-outsider@booker.test", "Посторонний")
    ch, sh, dh, oh = (
        auth_header(user["token"]) for user in (customer, supplier, dual, outsider)
    )

    def organization(headers, name, kind):
        result = client.post("/orgs", json={"name": name, "kind": kind}, headers=headers)
        assert result.status_code == 200, result.text
        return result.json()["id"]

    customer_org = organization(ch, "Заказчик", "customer")
    supplier_org = organization(sh, "Артист", "artist")
    foreign_org = organization(oh, "Чужая организация", "customer")
    for org_id, member_headers, role in (
        (customer_org, ch, "viewer"),
        (supplier_org, sh, "manager"),
        (foreign_org, oh, "viewer"),
    ):
        result = client.post(
            f"/orgs/{org_id}/members",
            json={"user_id": dual["user_id"], "role": role},
            headers=member_headers,
        )
        assert result.status_code == 200, result.text

    artist = client.post(
        "/artists", json={"organization_id": supplier_org, "name": "DJ Scope"}, headers=sh
    ).json()["id"]
    start = (now() + timedelta(days=12)).replace(microsecond=0)
    slot = client.post(
        "/slots",
        json={
            "resource_type": "artist", "resource_id": artist, "starts_at": start.isoformat(),
            "ends_at": (start + timedelta(hours=3)).isoformat(),
        },
        headers=sh,
    ).json()["id"]
    publish_artist(client, supplier, artist)
    event = client.post(
        "/events",
        json={
            "organization_id": customer_org, "title": "Синтетическая заявка",
            "event_date": start.isoformat(), "requirements": [{"category_code": "dj", "qty": 1}],
        },
        headers=ch,
    ).json()
    req = client.post(
        f"/events/{event['id']}/requests",
        json={
            "resource_type": "artist", "resource_id": artist,
            "requirement_id": event["requirements"][0]["id"],
        },
        headers=ch,
    ).json()["id"]
    url = f"/requests/{req}/conversation"
    message_url = f"/requests/{req}/messages"
    message = {"body": "Синтетический технический райдер", "idempotency_key": "scope-chat-1"}

    def scope(headers, org_id):
        return {**headers, "X-Booker-Org": org_id}

    sent = client.post(message_url, json=message, headers=scope(ch, customer_org))
    assert sent.status_code == 200, sent.text
    message_id = sent.json()["id"]

    def check_scope_matrix(expected_booking):
        # This actor belongs to both parties AND a third organization, so selecting
        # the third workspace must never disclose this conversation's contents.
        for headers, expected_status in (
            (scope(dh, foreign_org), 409),
            (dh, 409),
            (scope(ch, supplier_org), 403),
            (scope(oh, customer_org), 404),
            (oh, 404),
        ):
            denied = client.get(url, headers=headers)
            assert denied.status_code == expected_status, denied.text
            assert "messages" not in denied.json()
            assert message["body"] not in denied.text
            assert denied.headers["Cache-Control"] == "private, no-store"
            assert {"authorization", "x-booker-org"} <= {
                part.strip().lower() for part in denied.headers["Vary"].split(",")
            }

        confirmed = []
        for headers, org_id, side, can_write in (
            (ch, customer_org, "customer", True),
            (sh, supplier_org, "supplier", True),
            (scope(dh, customer_org), customer_org, "customer", False),
            (scope(dh, supplier_org), supplier_org, "supplier", True),
        ):
            result = client.get(url, headers=headers)
            assert result.status_code == 200, result.text
            body = result.json()
            assert body["viewer_org_id"] == org_id
            assert body["viewer_side"] == side
            assert body["can_write"] is can_write
            assert body["request_id"] == req
            assert body["booking_id"] == expected_booking
            assert body["request_status"] == ("Negotiation" if expected_booking else "RequestSent")
            assert body["customer_org_id"] == customer_org
            assert body["supplier_org_id"] == supplier_org
            assert result.headers["Cache-Control"] == "private, no-store"
            assert {"authorization", "x-booker-org"} <= {
                part.strip().lower() for part in result.headers["Vary"].split(",")
            }
            assert len([m for m in body["messages"] if m["id"] == message_id]) == 1
            confirmed.append(body["conversation_id"])
        assert len(set(confirmed)) == 1
        return confirmed[0]

    conversation_id = check_scope_matrix(None)
    # GET scope metadata does not imply a viewer has writer access in that scope.
    denied_send = client.post(
        message_url,
        headers=scope(dh, customer_org),
        json={"body": "Нет права отправки", "idempotency_key": "scope-viewer"},
    )
    assert denied_send.status_code == 403
    manager_send = client.post(
        message_url,
        headers=scope(dh, supplier_org),
        json={"body": "Менеджер отвечает", "idempotency_key": "scope-manager"},
    )
    assert manager_send.status_code == 200
    offer = client.post(
        f"/requests/{req}/offers",
        json={"honorarium_rub": 60000, "slot_id": slot},
        headers=scope(sh, supplier_org),
    )
    assert offer.status_code == 200, offer.text
    booking = offer.json()["booking_id"]
    assert check_scope_matrix(booking) == conversation_id
    replay = client.post(
        f"/deal-room/{booking}/messages", headers=scope(ch, customer_org), json=message
    )
    assert replay.status_code == 200
    assert replay.json() == {"id": message_id, "idempotent": True}
