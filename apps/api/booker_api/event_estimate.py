"""Private event detail estimate evidence, never a sum or payment balance."""

from typing import Literal, TypedDict

from sqlalchemy.orm import Session

from booker_api.contract_ack import body_hash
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

EstimateState = Literal["no_offer", "alternative", "accepted", "confirmed", "unknown", "inactive"]


class EstimateEvidence(TypedDict):
    state: EstimateState
    currency: Literal["RUB"]
    current_offer_rub: int | None
    accepted_offer_rub: int | None
    contracted_rub: int | None


_INACTIVE = frozenset({"Cancelled", "Declined", "Expired"})
_CONFIRMED = frozenset({"Confirmed", "InProgress", "Completed"})
_PENDING = frozenset({"Negotiation", "DateHeld", "AwaitingContract", "AwaitingPayment"})
_EFFECT = "technical_draft_acknowledgement"
_MAX_SAFE_INTEGER = 2**53 - 1
_WRITER_ROLES = frozenset({"owner", "admin", "manager"})


def _evidence(
    state: EstimateState,
    current: int | None = None,
    accepted: int | None = None,
    contracted: int | None = None,
) -> EstimateEvidence:
    return {
        "state": state,
        "currency": "RUB",
        "current_offer_rub": current,
        "accepted_offer_rub": accepted,
        "contracted_rub": contracted,
    }


def _amount(version: OfferVersion | None, offer: Offer, version_id: str | None) -> int | None:
    if (
        version is None
        or version.id != version_id
        or version.offer_id != offer.id
        or version.currency != "RUB"
        or type(version.total_rub) is not int
        or not 0 < version.total_rub <= _MAX_SAFE_INTEGER
    ):
        return None
    return version.total_rub


def _both_attributed(rows, customer: str, supplier: str) -> bool:
    expected = {"customer": customer, "supplier": supplier}
    matched = {
        row.side: row.actor_user_id
        for row in rows
        if row.organization_id == expected.get(row.side)
        and row.actor_user_id
        and row.attribution_status == "attributed"
        and row.actor_role_snapshot in _WRITER_ROLES
    }
    return set(matched) == set(expected) and len(set(matched.values())) == 2


def request_estimate_evidence(
    db: Session,
    event: Event,
    req: Request,
    offer: Offer | None,
    booking: Booking | None,
    current: OfferVersion | None,
) -> EstimateEvidence:
    """Expose only exact-scoped evidence; legacy/unresolved provenance stays unknown."""
    if req.event_id != event.id:
        return _evidence("unknown")
    if event.status in _INACTIVE or req.status in _INACTIVE or (booking and booking.status in _INACTIVE):
        return _evidence("inactive")
    if offer is None:
        return _evidence("no_offer" if req.status in {"Draft", "RequestSent"} else "unknown")
    if offer.request_id != req.id or booking is None or booking.offer_id != offer.id or booking.event_id != event.id:
        return _evidence("unknown")
    # Use the immutable participant snapshot, not mutable profile ownership.
    conversation = db.query(Conversation).filter_by(request_id=req.id).one_or_none()
    if (
        conversation is None
        or conversation.booking_id != booking.id
        or conversation.customer_org_id != event.organization_id
        or conversation.supplier_org_id != req.supplier_org_id
        or conversation.customer_org_id == conversation.supplier_org_id
    ):
        return _evidence("unknown")

    current_amount = _amount(current, offer, offer.active_version_id)
    if booking.status not in _CONFIRMED | _PENDING:
        return _evidence("unknown", current_amount)
    if not booking.accepted_offer_version_id:
        if booking.status == "Negotiation" and current_amount is not None:
            return _evidence("alternative", current_amount)
        return _evidence("unknown", current_amount)
    accepted = db.get(OfferVersion, booking.accepted_offer_version_id)
    accepted_amount = _amount(accepted, offer, booking.accepted_offer_version_id)
    if (
        accepted_amount is None
        or accepted is None
        or not (accepted.customer_ack and accepted.supplier_ack)
        or not _both_attributed(
            db.query(OfferAcknowledgement).filter_by(offer_version_id=accepted.id).all(),
            conversation.customer_org_id,
            conversation.supplier_org_id,
        )
    ):
        return _evidence("unknown", current_amount)

    if booking.status in _PENDING:
        if accepted.id != offer.active_version_id or current_amount is None:
            return _evidence("unknown", current_amount)
        return _evidence("accepted", current_amount, accepted_amount)

    # A confirmed booking's historical accepted version is not interchangeable
    # with a later active proposal. Require the exact acknowledged draft snapshot.
    contract = db.query(Contract).filter_by(booking_id=booking.id).one_or_none()
    if (
        contract is None
        or contract.offer_version_id != accepted.id
        or not isinstance(contract.body, str)
        or not contract.body
        or body_hash(contract.body) != contract.body_sha256
        or contract.effect != _EFFECT
        or not _both_attributed(
            db.query(ContractSignature).filter_by(
                contract_id=contract.id,
                offer_version_id=accepted.id,
                body_sha256=contract.body_sha256,
                effect=_EFFECT,
            ).all(),
            conversation.customer_org_id,
            conversation.supplier_org_id,
        )
    ):
        return _evidence("unknown", current_amount, accepted_amount)
    return _evidence("confirmed", current_amount, accepted_amount, accepted_amount)
