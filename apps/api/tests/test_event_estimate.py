"""Scoped estimate evidence is not a sum of competing proposals."""

import pytest

from booker_api.contract_ack import (
    EFFECT,
    LEGAL_PACK_VERSION,
    TEMPLATE_VERSION,
    body_hash,
    render_contract,
)
from booker_api.models import (
    Booking,
    Contract,
    ContractSignature,
    Event,
    Offer,
    OfferAcknowledgement,
    OfferVersion,
)
from tests.conftest import auth_header, contract_otps, register
from tests.test_offers import ack_both, setup_negotiation


def _get(client, ctx, headers=None):
    response = client.get(
        f"/events/{ctx['event']['id']}", headers=headers or auth_header(ctx["customer"]["token"])
    )
    assert response.status_code == 200, response.text
    return {row["id"]: row for row in response.json()["requests"]}


def _expected(state, current=None, accepted=None, contracted=None):
    return {
        "state": state,
        "currency": "RUB",
        "current_offer_rub": current,
        "accepted_offer_rub": accepted,
        "contracted_rub": contracted,
    }


def _second_offer(client, ctx):
    cust = auth_header(ctx["customer"]["token"])
    supplier = auth_header(ctx["owner"]["token"])
    # Another proposal for the same required role; neither is selected simply by existing.
    request = client.post(
        f"/events/{ctx['event']['id']}/requests",
        json={"resource_type": "artist", "resource_id": ctx["artist"]["id"],
              "requirement_id": ctx["event"]["requirements"][0]["id"]},
        headers=cust,
    )
    assert request.status_code == 200, request.text
    offered = client.post(
        f"/requests/{request.json()['id']}/offers",
        json={"honorarium_rub": 150000, "slot_id": ctx["slot"]["id"]},
        headers=supplier,
    )
    assert offered.status_code == 200, offered.text
    return request.json()["id"], offered.json()


def test_event_estimate_competing_offers_and_exact_acceptance(client, SessionLocal):
    ctx = setup_negotiation(client)
    req_id = ctx["request"]["id"]
    amount = ctx["offer"]["version"]["total_rub"]
    rows = _get(client, ctx)
    assert rows[req_id]["estimate"] == _expected("alternative", amount)
    plain = client.post(
        f"/events/{ctx['event']['id']}/requests",
        json={"resource_type": "artist", "resource_id": ctx["artist"]["id"]},
        headers=auth_header(ctx["customer"]["token"]),
    )
    assert plain.status_code == 200
    assert _get(client, ctx)[plain.json()["id"]]["estimate"] == _expected("no_offer")
    second_id, second = _second_offer(client, ctx)
    second_amount = second["version"]["total_rub"]
    rows = _get(client, ctx)
    assert rows[req_id]["requirement_id"] == rows[second_id]["requirement_id"]
    assert rows[req_id]["estimate"] == _expected("alternative", amount)
    assert rows[second_id]["estimate"] == _expected("alternative", second_amount)
    ack_both(client, ctx)
    assert _get(client, ctx)[req_id]["estimate"] == _expected("accepted", amount, amount)
    viewer = register(client, "estimate-viewer@booker.test")
    vh = auth_header(viewer["token"])
    ch = auth_header(ctx["customer"]["token"])
    assert client.post(f"/orgs/{ctx['cust_org']['id']}/members",
                       json={"user_id": viewer["user_id"], "role": "viewer"}, headers=ch).status_code == 200
    assert _get(client, ctx, vh)[req_id]["estimate"] == _expected("accepted", amount, amount)
    assert client.get(f"/events/{ctx['event']['id']}", headers=auth_header(ctx["owner"]["token"])).status_code == 403
    with SessionLocal() as db:
        booking = db.get(Booking, ctx["booking_id"])
        booking.accepted_offer_version_id = second["version"]["quote_id"]
        db.commit()
    assert _get(client, ctx)[req_id]["estimate"] == _expected("unknown", amount)
    with SessionLocal() as db:
        booking = db.get(Booking, ctx["booking_id"])
        booking.accepted_offer_version_id = None
        offer = db.get(Offer, ctx["offer"]["id"])
        offer.active_version_id = second["version"]["quote_id"]
        db.commit()
    row = _get(client, ctx)[req_id]
    assert row["estimate"] == _expected("unknown")
    assert "offer_total_rub" not in row


def test_event_estimate_confirmed_requires_exact_bound_evidence(client, SessionLocal):
    ctx = setup_negotiation(client)
    req_id = ctx["request"]["id"]
    amount = ctx["offer"]["version"]["total_rub"]
    ack_both(client, ctx)
    ch = auth_header(ctx["customer"]["token"])
    assert client.post(f"/bookings/{ctx['booking_id']}/hold", headers=ch).status_code == 200
    contract = client.post(f"/bookings/{ctx['booking_id']}/contract", headers=ch).json()
    otps = contract_otps(SessionLocal, contract["id"])
    for side, token in (("customer", ctx["customer"]["token"]), ("supplier", ctx["owner"]["token"])):
        response = client.post(f"/contracts/{contract['id']}/sign", headers=auth_header(token),
                               json={"otp": otps[f"otp_{side}"], "body_hash": contract["body_sha256"]})
        assert response.status_code == 200, response.text
    assert _get(client, ctx)[req_id]["estimate"] == _expected("accepted", amount, amount)
    # Only the isolated fixture status is set; no payment is sent.
    with SessionLocal() as db:
        booking = db.get(Booking, ctx["booking_id"])
        booking.status = "Confirmed"
        db.commit()
    assert _get(client, ctx)[req_id]["estimate"] == _expected("confirmed", amount, amount, amount)
    with SessionLocal() as db:
        offer = db.get(Offer, ctx["offer"]["id"])
        other = OfferVersion(offer_id=offer.id, honorarium_rub=200000, total_rub=200000,
                             commission_rate=0, commission_rub=0, currency="RUB")
        db.add(other)
        db.flush()
        offer.active_version_id = other.id
        db.commit()
    assert _get(client, ctx)[req_id]["estimate"] == _expected("confirmed", 200000, amount, amount)
    with SessionLocal() as db:
        booking = db.get(Booking, ctx["booking_id"])
        booking.accepted_offer_version_id = None
        db.commit()
    assert _get(client, ctx)[req_id]["estimate"] == _expected("unknown", 200000)
    with SessionLocal() as db:
        booking = db.get(Booking, ctx["booking_id"])
        booking.status = "Cancelled"
        db.commit()
    assert _get(client, ctx)[req_id]["estimate"] == _expected("inactive")


def test_event_estimate_invalid_currency_missing_version_and_inactive_event(client, SessionLocal):
    ctx = setup_negotiation(client)
    req_id = ctx["request"]["id"]
    with SessionLocal() as db:
        offer = db.get(Offer, ctx["offer"]["id"])
        version = OfferVersion(offer_id=offer.id, honorarium_rub=90000, total_rub=90000,
                               commission_rate=0, commission_rub=0, currency="USD")
        db.add(version)
        db.flush()
        offer.active_version_id = version.id
        db.commit()
    row = _get(client, ctx)[req_id]
    assert row["estimate"] == _expected("unknown")
    assert row["offer_total_rub"] == 90000  # legacy shape not changed
    with SessionLocal() as db:
        offer = db.get(Offer, ctx["offer"]["id"])
        version = OfferVersion(offer_id=offer.id, honorarium_rub=0, total_rub=0,
                               commission_rate=0, commission_rub=0, currency="RUB")
        db.add(version)
        db.flush()
        offer.active_version_id = version.id
        db.commit()
    assert _get(client, ctx)[req_id]["estimate"] == _expected("unknown")
    with SessionLocal() as db:
        offer = db.get(Offer, ctx["offer"]["id"])
        offer.active_version_id = "missing"
        db.commit()
    assert _get(client, ctx)[req_id]["estimate"] == _expected("unknown")
    with SessionLocal() as db:
        event = db.get(Event, ctx["event"]["id"])
        event.status = "Cancelled"
        db.commit()
    assert _get(client, ctx)[req_id]["estimate"] == _expected("inactive")


def test_event_estimate_confirmed_without_exact_contract_stays_unknown(client, SessionLocal):
    ctx = setup_negotiation(client)
    req_id = ctx["request"]["id"]
    amount = ctx["offer"]["version"]["total_rub"]
    ack_both(client, ctx)
    with SessionLocal() as db:
        booking = db.get(Booking, ctx["booking_id"])
        booking.status = "Confirmed"
        db.commit()
    assert _get(client, ctx)[req_id]["estimate"] == _expected("unknown", amount, amount)
    with SessionLocal() as db:
        booking = db.get(Booking, ctx["booking_id"])
        booking.status = "Dispute"
        db.commit()
    assert _get(client, ctx)[req_id]["estimate"] == _expected("unknown", amount)


@pytest.mark.parametrize("role", ["viewer", None, "unknown", "platform_admin"])
def test_event_estimate_ack_actor_snapshot_requires_writer(client, SessionLocal, role):
    ctx = setup_negotiation(client)
    req_id = ctx["request"]["id"]
    amount = ctx["offer"]["version"]["total_rub"]
    version_id = ctx["offer"]["version"]["quote_id"]
    response = client.post(f"/offers/{ctx['offer']['id']}/ack",
                           headers=auth_header(ctx["customer"]["token"]),
                           json={"side": "customer", "quote_id": version_id})
    assert response.status_code == 200
    # Construct a historical/malformed fixture row on initial insertion; the
    # append-only ORM and DB constraints never get disabled.
    with SessionLocal() as db:
        db.add(OfferAcknowledgement(
            offer_version_id=version_id, side="supplier",
            organization_id=ctx["artist_org"]["id"], actor_user_id=ctx["owner"]["user_id"],
            actor_role_snapshot=role, attribution_status="attributed",
        ))
        db.get(OfferVersion, version_id).supplier_ack = True
        db.get(Booking, ctx["booking_id"]).accepted_offer_version_id = version_id
        db.commit()
    assert _get(client, ctx)[req_id]["estimate"] == _expected("unknown", amount)


@pytest.mark.parametrize("fault", ["tampered_body", "nonhex_hash", "wrong_hash", "uppercase_hash",
                                    "viewer", None, "unknown", "platform_admin"])
def test_event_estimate_confirmed_contract_body_integrity_and_signature_writer(client, SessionLocal, fault):
    ctx = setup_negotiation(client)
    req_id = ctx["request"]["id"]
    amount = ctx["offer"]["version"]["total_rub"]
    ack_both(client, ctx)
    ch = auth_header(ctx["customer"]["token"])
    assert client.post(f"/bookings/{ctx['booking_id']}/hold", headers=ch).status_code == 200
    with SessionLocal() as db:
        booking = db.get(Booking, ctx["booking_id"])
        booking.status = "Confirmed"
        version = db.get(OfferVersion, booking.accepted_offer_version_id)
        original_body = render_contract(version)
        original_hash = body_hash(original_body)
        body, digest = original_body, original_hash
        if fault == "tampered_body":
            body += "\nИзменённый текст"
        elif fault == "nonhex_hash":
            digest = "g" * 64
        elif fault == "wrong_hash":
            digest = "a" * 64
        elif fault == "uppercase_hash":
            digest = original_hash.upper()
        # Construct storage corruption on initial insertion; contract snapshot
        # and attestation triggers remain active throughout the fixture.
        stored = Contract(
            booking_id=booking.id, offer_version_id=version.id, body=body,
            body_sha256=digest, effect=EFFECT, legal_pack_version=LEGAL_PACK_VERSION,
            template_key=TEMPLATE_VERSION, customer_signed=True, supplier_signed=True,
        )
        db.add(stored)
        db.flush()
        # Insert historical/malformed attestations with matching stored hash.
        # The valid actual signing path is covered by the existing positive test.
        for side, org, actor, role in (
            ("customer", ctx["cust_org"]["id"], ctx["customer"]["user_id"], "owner"),
            ("supplier", ctx["artist_org"]["id"], ctx["owner"]["user_id"], "owner"),
        ):
            if side == "customer" and fault in {"viewer", None, "unknown", "platform_admin"}:
                role = fault
            db.add(ContractSignature(
                contract_id=stored.id, side=side, organization_id=org,
                actor_user_id=actor, actor_role_snapshot=role,
                offer_version_id=stored.offer_version_id, body_sha256=stored.body_sha256,
                effect=stored.effect, attribution_status="attributed",
            ))
        db.commit()
    assert _get(client, ctx)[req_id]["estimate"] == _expected("unknown", amount, amount)
