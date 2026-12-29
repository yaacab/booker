"""Private event detail estimate evidence, never a sum or payment balance."""

from collections import defaultdict
from dataclasses import dataclass, field
from typing import Literal, TypedDict

from sqlalchemy import and_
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


@dataclass
class EventEstimateContext:
    """Only estimate rows reachable from one already-authorized event."""

    event_id: str
    conversations: dict[str, Conversation] = field(default_factory=dict)
    accepted_versions: dict[str, OfferVersion] = field(default_factory=dict)
    acknowledgements: dict[str, list[OfferAcknowledgement]] = field(default_factory=dict)
    contracts: dict[str, Contract] = field(default_factory=dict)
    signatures: dict[str, list[ContractSignature]] = field(default_factory=dict)


def load_event_estimate_context(db: Session, event: Event) -> EventEstimateContext:
    """Five scoped reads at most; no per-request queries or unbounded IN lists."""
    context = EventEstimateContext(event.id)
    if event.status in _INACTIVE:
        return context

    def scoped(model):
        # Both event relationships and the participant snapshot must agree.
        return (
            db.query(model)
            .select_from(Booking)
            .join(Offer, Offer.id == Booking.offer_id)
            .join(Request, Request.id == Offer.request_id)
            .join(
                Conversation,
                and_(
                    Conversation.request_id == Request.id,
                    Conversation.booking_id == Booking.id,
                    Conversation.customer_org_id == event.organization_id,
                    Conversation.supplier_org_id == Request.supplier_org_id,
                    Conversation.customer_org_id != Conversation.supplier_org_id,
                ),
            )
            .filter(
                Request.event_id == event.id,
                Booking.event_id == event.id,
                Request.status.notin_(_INACTIVE),
                Booking.status.notin_(_INACTIVE),
            )
        )

    def accepted(model):
        # Never load another offer's accepted-version rows, even if a damaged
        # booking references such an ID.
        return (
            scoped(model)
            .join(
                OfferVersion,
                and_(
                    OfferVersion.id == Booking.accepted_offer_version_id,
                    OfferVersion.offer_id == Offer.id,
                ),
            )
            .filter(Booking.status.in_(_PENDING | _CONFIRMED))
        )

    def contracted(model):
        return (
            accepted(model)
            .join(
                Contract,
                and_(
                    Contract.booking_id == Booking.id,
                    Contract.offer_version_id == OfferVersion.id,
                ),
            )
            .filter(Booking.status.in_(_CONFIRMED))
        )

    context.conversations = {row.request_id: row for row in scoped(Conversation).all()}
    context.accepted_versions = {row.id: row for row in accepted(OfferVersion).all()}
    acknowledgements: dict[str, list[OfferAcknowledgement]] = defaultdict(list)
    for row in (
        accepted(OfferAcknowledgement)
        .join(OfferAcknowledgement, OfferAcknowledgement.offer_version_id == OfferVersion.id)
        .all()
    ):
        acknowledgements[row.offer_version_id].append(row)
    context.acknowledgements = dict(acknowledgements)
    context.contracts = {row.booking_id: row for row in contracted(Contract).all()}
    signatures: dict[str, list[ContractSignature]] = defaultdict(list)
    for row in (
        contracted(ContractSignature)
        .join(
            ContractSignature,
            and_(
                ContractSignature.contract_id == Contract.id,
                ContractSignature.offer_version_id == OfferVersion.id,
                ContractSignature.body_sha256 == Contract.body_sha256,
                ContractSignature.effect == _EFFECT,
            ),
        )
        .all()
    ):
        signatures[row.contract_id].append(row)
    context.signatures = dict(signatures)
    return context


def request_estimate_evidence(
    context: EventEstimateContext,
    event: Event,
    req: Request,
    offer: Offer | None,
    booking: Booking | None,
    current: OfferVersion | None,
) -> EstimateEvidence:
    """Expose only exact-scoped evidence; legacy/unresolved provenance stays unknown."""
    if context.event_id != event.id or req.event_id != event.id:
        return _evidence("unknown")
    if (
        event.status in _INACTIVE
        or req.status in _INACTIVE
        or (booking and booking.status in _INACTIVE)
    ):
        return _evidence("inactive")
    if offer is None:
        return _evidence("no_offer" if req.status in {"Draft", "RequestSent"} else "unknown")
    if (
        offer.request_id != req.id
        or booking is None
        or booking.offer_id != offer.id
        or booking.event_id != event.id
    ):
        return _evidence("unknown")
    # Use the immutable participant snapshot, not mutable profile ownership.
    conversation = context.conversations.get(req.id)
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
    accepted = context.accepted_versions.get(booking.accepted_offer_version_id)
    accepted_amount = _amount(accepted, offer, booking.accepted_offer_version_id)
    if (
        accepted_amount is None
        or accepted is None
        or not (accepted.customer_ack and accepted.supplier_ack)
        or not _both_attributed(
            context.acknowledgements.get(accepted.id, []),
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
    contract = context.contracts.get(booking.id)
    if (
        contract is None
        or contract.offer_version_id != accepted.id
        or not isinstance(contract.body, str)
        or not contract.body
        or body_hash(contract.body) != contract.body_sha256
        or contract.effect != _EFFECT
        or not _both_attributed(
            [
                row
                for row in context.signatures.get(contract.id, [])
                if row.contract_id == contract.id
                and row.offer_version_id == accepted.id
                and row.body_sha256 == contract.body_sha256
                and row.effect == _EFFECT
            ],
            conversation.customer_org_id,
            conversation.supplier_org_id,
        )
    ):
        return _evidence("unknown", current_amount, accepted_amount)
    return _evidence("confirmed", current_amount, accepted_amount, accepted_amount)
