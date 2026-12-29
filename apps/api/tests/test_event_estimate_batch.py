"""Bound estimate-query growth and retain exact private event-scoped evidence."""

from collections import Counter

import pytest
from sqlalchemy import event as sql_event

from booker_api.contract_ack import (
    EFFECT,
    LEGAL_PACK_VERSION,
    TEMPLATE_VERSION,
    body_hash,
    render_contract,
)
from booker_api.event_estimate import load_event_estimate_context
from booker_api.models import (
    Booking,
    Contract,
    ContractSignature,
    Conversation,
    Event,
    Offer,
    OfferAcknowledgement,
    OfferVersion,
    Request,
)
from tests.conftest import auth_header, register
from tests.test_offers import setup_negotiation


def _seed_mixed(client, SessionLocal, size):
    ctx = setup_negotiation(client)
    customer = ctx["cust_org"]["id"]
    supplier = ctx["artist_org"]["id"]
    event_id = ctx["event"]["id"]
    with SessionLocal() as db:
        initial = db.get(Request, ctx["request"]["id"])
        for i in range(1, size):
            # Mix alternatives, accepted pending and confirmed fixture statuses.
            mode = i % 3
            req = Request(
                event_id=event_id,
                requirement_id=initial.requirement_id,
                resource_type=initial.resource_type,
                resource_id=initial.resource_id,
                supplier_org_id=supplier,
                status="Negotiation",
            )
            db.add(req)
            db.flush()
            offer = Offer(request_id=req.id)
            db.add(offer)
            db.flush()
            version = OfferVersion(
                offer_id=offer.id,
                honorarium_rub=10000,
                total_rub=10000,
                commission_rate=0,
                commission_rub=0,
                currency="RUB",
                customer_ack=mode > 0,
                supplier_ack=mode > 0,
            )
            db.add(version)
            db.flush()
            offer.active_version_id = version.id
            booking = Booking(
                event_id=event_id,
                offer_id=offer.id,
                slot_id=ctx["slot"]["id"],
                accepted_offer_version_id=version.id if mode else None,
                status="Confirmed" if mode == 2 else "Negotiation",
            )
            db.add(booking)
            db.flush()
            db.add(
                Conversation(
                    request_id=req.id,
                    booking_id=booking.id,
                    customer_org_id=customer,
                    supplier_org_id=supplier,
                    customer_name_snapshot="Synthetic C",
                    supplier_name_snapshot="Synthetic S",
                )
            )
            parties = [
                ("customer", customer, ctx["customer"]["user_id"]),
                ("supplier", supplier, ctx["owner"]["user_id"]),
            ]
            if mode:
                db.add_all(
                    [
                        OfferAcknowledgement(
                            offer_version_id=version.id,
                            side=side,
                            organization_id=org,
                            actor_user_id=actor,
                            actor_role_snapshot="owner",
                        )
                        for side, org, actor in parties
                    ]
                )
            if mode == 2:
                body = render_contract(version)
                digest = body_hash(body)
                contract = Contract(
                    booking_id=booking.id,
                    offer_version_id=version.id,
                    body=body,
                    body_sha256=digest,
                    effect=EFFECT,
                    legal_pack_version=LEGAL_PACK_VERSION,
                    template_key=TEMPLATE_VERSION,
                    customer_signed=True,
                    supplier_signed=True,
                )
                db.add(contract)
                db.flush()
                db.add_all(
                    [
                        ContractSignature(
                            contract_id=contract.id,
                            side=side,
                            organization_id=org,
                            actor_user_id=actor,
                            actor_role_snapshot="owner",
                            offer_version_id=version.id,
                            body_sha256=digest,
                            effect=EFFECT,
                        )
                        for side, org, actor in parties
                    ]
                )
        db.commit()
    return ctx


@pytest.mark.parametrize("size", [25, 100])
def test_estimate_batch_query_bound(client, SessionLocal, engine, size):
    ctx = _seed_mixed(client, SessionLocal, size)
    table_counts = Counter()
    estimate_tables = {
        "conversations",
        "offer_acknowledgements",
        "contracts",
        "contract_signatures",
    }

    def before_cursor(conn, cursor, statement, parameters, context, executemany):
        words = statement.lower().split()
        if words and words[0] == "select" and "from" in words:
            tables = {words[i + 1] for i, word in enumerate(words[:-1]) if word in {"from", "join"}}
            if estimate_tables.intersection(tables):
                table_counts["estimate"] += 1

    sql_event.listen(engine, "before_cursor_execute", before_cursor)
    try:
        response = client.get(
            f"/events/{ctx['event']['id']}", headers=auth_header(ctx["customer"]["token"])
        )
    finally:
        sql_event.remove(engine, "before_cursor_execute", before_cursor)
    assert response.status_code == 200
    rows = response.json()["requests"]
    assert len(rows) == size
    assert len({row["id"] for row in rows}) == size
    counts = Counter(row["estimate"]["state"] for row in rows)
    assert counts == (
        {"accepted": 8, "alternative": 9, "confirmed": 8}
        if size == 25
        else {"accepted": 33, "alternative": 34, "confirmed": 33}
    )
    for row in rows:
        estimate = row["estimate"]
        assert estimate["current_offer_rub"] == row["offer_total_rub"]
        assert estimate["accepted_offer_rub"] == (
            row["offer_total_rub"] if estimate["state"] in {"accepted", "confirmed"} else None
        )
        assert estimate["contracted_rub"] == (
            row["offer_total_rub"] if estimate["state"] == "confirmed" else None
        )
    # Count each SELECT touching estimate tables, including JOINs, only once.
    assert table_counts["estimate"] <= 5


def test_estimate_scope_does_not_follow_foreign_event_or_offer(client, SessionLocal):
    ctx = _seed_mixed(client, SessionLocal, 4)
    foreign_user = register(client, "estimate-foreign@booker.test")
    fh = auth_header(foreign_user["token"])
    foreign_org = client.post(
        "/orgs", json={"name": "Foreign", "kind": "customer"}, headers=fh
    ).json()
    with SessionLocal() as db:
        initial = db.get(Request, ctx["request"]["id"])
        own_event = db.get(Event, initial.event_id)
        foreign_event = Event(
            organization_id=foreign_org["id"],
            title="Foreign",
            city=own_event.city,
            event_date=own_event.event_date,
            status="Draft",
        )
        db.add(foreign_event)
        db.flush()
        foreign_request = Request(
            event_id=foreign_event.id,
            resource_type=initial.resource_type,
            resource_id=initial.resource_id,
            supplier_org_id=initial.supplier_org_id,
            status="Negotiation",
        )
        db.add(foreign_request)
        db.flush()
        foreign_offer = Offer(request_id=foreign_request.id)
        db.add(foreign_offer)
        db.flush()
        foreign_version = OfferVersion(
            offer_id=foreign_offer.id,
            honorarium_rub=123456,
            total_rub=123456,
            commission_rate=0,
            commission_rub=0,
            currency="RUB",
        )
        db.add(foreign_version)
        db.flush()
        foreign_offer.active_version_id = foreign_version.id
        foreign_id, foreign_version_id, foreign_event_id = (
            foreign_request.id,
            foreign_version.id,
            foreign_event.id,
        )
        db.commit()
    path = f"/events/{ctx['event']['id']}"
    headers = auth_header(ctx["customer"]["token"])
    p = lambda: client.get(path, headers=headers).json()["requests"]
    before = p()
    rows = {r["id"]: r for r in before}
    assert foreign_id not in rows
    with SessionLocal() as db:
        b = db.get(Booking, ctx["booking_id"])
        b.accepted_offer_version_id = foreign_version_id
        db.commit()
    with SessionLocal() as db:
        scoped = load_event_estimate_context(db, db.get(Event, ctx["event"]["id"]))
        assert foreign_version_id not in scoped.accepted_versions
        assert foreign_id not in scoped.conversations
    after = {r["id"]: r for r in p()}
    assert after[ctx["request"]["id"]]["estimate"] == {
        "state": "unknown",
        "currency": "RUB",
        "current_offer_rub": rows[ctx["request"]["id"]]["offer_total_rub"],
        "accepted_offer_rub": None,
        "contracted_rub": None,
    }
    assert {k: v for k, v in after.items() if k != ctx["request"]["id"]} == {
        k: v for k, v in rows.items() if k != ctx["request"]["id"]
    }
    with SessionLocal() as db:
        b = db.get(Booking, ctx["booking_id"])
        b.event_id = foreign_event_id
        db.commit()
    with SessionLocal() as db:
        scoped = load_event_estimate_context(db, db.get(Event, ctx["event"]["id"]))
        assert ctx["request"]["id"] not in scoped.conversations
        assert ctx["booking_id"] not in scoped.contracts
        assert foreign_version_id not in scoped.accepted_versions
    result = {r["id"]: r for r in p()}
    assert result[ctx["request"]["id"]]["estimate"] == {
        "state": "unknown",
        "currency": "RUB",
        "current_offer_rub": None,
        "accepted_offer_rub": None,
        "contracted_rub": None,
    }
    assert foreign_id not in result
    assert client.get(path, headers=fh).status_code == 403
