"""Private, prospective supplier response measurement. No transport or storage.

A future trusted adapter must construct the immutable request/profile/party scope
and prove committed, prospective receipts (historical received_at was backfilled).
Do not build inputs from client claims or raw transcript contents. Opt-in, scoped
owner preview, revocation, delayed public projection and entitlements are separate
gates; this helper does not authorize or publish any measurement.
"""

from collections import defaultdict
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Literal

ProfileKind = Literal["artist", "venue"]
MeanBucket = Literal[
    "within_15_minutes",
    "within_1_hour",
    "within_4_hours",
    "within_1_day",
    "within_3_days",
    "within_7_days",
]
_LOOKBACK = timedelta(days=30)
_REPLY_WINDOW = timedelta(days=7)
_MIN_CUSTOMERS = 10
_MAX_ROWS = 20_000
_BUCKETS: tuple[tuple[timedelta, MeanBucket], ...] = (
    (timedelta(minutes=15), "within_15_minutes"),
    (timedelta(hours=1), "within_1_hour"),
    (timedelta(hours=4), "within_4_hours"),
    (timedelta(days=1), "within_1_day"),
    (timedelta(days=3), "within_3_days"),
    (_REPLY_WINDOW, "within_7_days"),
)


@dataclass(frozen=True)
class ActivityContext:
    profile_kind: ProfileKind
    profile_id: str
    supplier_org_id: str
    collection_started_at: datetime | None
    now: datetime


@dataclass(frozen=True)
class ConversationScope:
    conversation_id: str
    request_id: str
    profile_kind: ProfileKind
    profile_id: str
    supplier_org_id: str
    customer_org_id: str
    bound_at: datetime


@dataclass(frozen=True)
class ChatReceipt:
    scope: ConversationScope
    receipt_id: str
    sequence: int
    received_at: datetime
    author_side: Literal["customer", "supplier"]
    author_org_id: str
    author_actor_id: str
    kind: str
    attributed: bool
    trusted_prospective: bool
    automated: bool
    attribution_conflict: bool


@dataclass(frozen=True)
class SupplierResponseActivity:
    status: Literal["unknown", "measured"]
    mean_bucket: MeanBucket | None = None


_UNKNOWN = SupplierResponseActivity("unknown")


def _instant(value: datetime | None) -> datetime | None:
    if not isinstance(value, datetime) or value.tzinfo is None:
        return None
    try:
        if value.utcoffset() is None:
            return None
        return value.astimezone(timezone.utc)
    except (ValueError, OverflowError):
        return None


def _identifier(value: object) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _target(scope: ConversationScope, context: ActivityContext) -> bool:
    return (
        scope.profile_kind == context.profile_kind
        and scope.profile_id == context.profile_id
        and scope.supplier_org_id == context.supplier_org_id
    )


def _validated_conversations(
    context: ActivityContext, receipts: tuple[ChatReceipt, ...]
) -> Iterator[tuple[ConversationScope, list[tuple[ChatReceipt, datetime]]]]:
    """Internal exact-scope prospective eligible streams; never return to clients."""
    now = _instant(context.now)
    epoch = _instant(context.collection_started_at)
    if (
        now is None or epoch is None or epoch > now or len(receipts) > _MAX_ROWS
        or context.profile_kind not in ("artist", "venue")
        or not _identifier(context.profile_id)
        or not _identifier(context.supplier_org_id)
    ):
        return

    by_conversation: dict[str, list[ChatReceipt]] = defaultdict(list)
    by_request: dict[str, set[str]] = defaultdict(set)
    by_receipt: dict[str, ChatReceipt] = {}
    ambiguous: set[str] = set()
    for row in receipts:
        scope = row.scope
        if not _identifier(scope.conversation_id) or not _identifier(scope.request_id):
            continue
        by_request[scope.request_id].add(scope.conversation_id)
        if not _identifier(row.receipt_id):
            ambiguous.add(scope.conversation_id)
            continue
        previous = by_receipt.get(row.receipt_id)
        if previous is not None:
            if row != previous or _instant(row.received_at) != _instant(previous.received_at):
                ambiguous.update((scope.conversation_id, previous.scope.conversation_id))
            continue
        by_receipt[row.receipt_id] = row
        by_conversation[scope.conversation_id].append(row)

    # Candidate scope is exact and immutable across receipts. Conflicting
    # identities fail closed rather than taking whichever row arrived first.
    for conv_id, rows in by_conversation.items():
        scope = rows[0].scope
        bound = _instant(scope.bound_at)
        if (
            conv_id in ambiguous or len(by_request[scope.request_id]) != 1
            or not _target(scope, context) or not _identifier(scope.customer_org_id)
            or scope.customer_org_id == scope.supplier_org_id
            or bound is None or not epoch <= bound <= now
            or any(row.scope != scope or _instant(row.scope.bound_at) != bound for row in rows)
        ):
            continue
        if any(type(row.sequence) is not int or row.sequence < 1 for row in rows):
            continue
        if len({row.sequence for row in rows}) != len(rows):
            continue

        eligible: list[tuple[ChatReceipt, datetime]] = []
        for row in sorted(rows, key=lambda row: row.sequence):
            time = _instant(row.received_at)
            org = (
                scope.customer_org_id if row.author_side == "customer"
                else scope.supplier_org_id if row.author_side == "supplier"
                else None
            )
            if (
                row.kind != "chat"
                or row.trusted_prospective is not True or row.attributed is not True
                or row.automated is not False or row.attribution_conflict is not False
                or org is None or row.author_org_id != org or not _identifier(row.author_actor_id)
            ):
                continue
            # A trusted, attributed receipt with a bad instant cannot safely
            # be skipped in favour of a later apparently valid first reply.
            # Reject the entire conversation on inconsistent receipt ordering.
            if time is None or not bound <= time <= now or (eligible and time < eligible[-1][1]):
                eligible = []
                break
            eligible.append((row, time))

        # A person acting on both sides is not an independent response.
        # The trusted adapter must additionally flag dual-party attribution
        # conflicts, even when only one side appears in these receipts.
        customer_actors = {row.author_actor_id for row, _ in eligible if row.author_side == "customer"}
        supplier_actors = {row.author_actor_id for row, _ in eligible if row.author_side == "supplier"}
        if customer_actors & supplier_actors:
            continue

        if eligible:
            yield scope, eligible


def measure_supplier_response(
    context: ActivityContext, receipts: tuple[ChatReceipt, ...]
) -> SupplierResponseActivity:
    """Bucket the mean among timely first replies, with enough matured customers.

    Cohort: first eligible customer receipt 7–30 days before now, at/after
    collection start. One oldest matured conversation per independent customer,
    deterministically by first timestamp then request/conversation identity.
    Public recency is intentionally absent: even coarse last activity can expose
    behavioral presence without additional opt-in and a delayed projection.
    """
    now = _instant(context.now)
    epoch = _instant(context.collection_started_at)
    if (
        now is None or epoch is None or epoch > now or len(receipts) > _MAX_ROWS
        or context.profile_kind not in ("artist", "venue")
        or not _identifier(context.profile_id)
        or not _identifier(context.supplier_org_id)
    ):
        return _UNKNOWN
    try:
        earliest, latest = now - _LOOKBACK, now - _REPLY_WINDOW
    except OverflowError:
        return _UNKNOWN

    first_by_customer: dict[str, tuple[tuple[datetime, str, str], timedelta | None]] = {}
    for scope, eligible in _validated_conversations(context, receipts):
        conv_id = scope.conversation_id
        start = next((i for i, (row, _) in enumerate(eligible) if row.author_side == "customer"), None)
        if start is None:
            continue
        first, started = eligible[start]
        if not earliest <= started <= latest:
            continue
        delay = next(
            (
                time - started
                for row, time in eligible[start + 1:]
                if row.author_side == "supplier" and row.author_actor_id != first.author_actor_id
                and timedelta(0) <= time - started <= _REPLY_WINDOW
            ),
            None,
        )
        key = (started, scope.request_id, conv_id)
        previous = first_by_customer.get(scope.customer_org_id)
        if previous is None or key < previous[0]:
            first_by_customer[scope.customer_org_id] = (key, delay)

    samples = [delay for _, delay in first_by_customer.values() if delay is not None]
    count = len(first_by_customer)
    if count < _MIN_CUSTOMERS or len(samples) * 5 < count * 4:
        return _UNKNOWN
    total = sum(samples, timedelta(0))
    return next(
        SupplierResponseActivity("measured", bucket)
        for limit, bucket in _BUCKETS
        if total <= limit * len(samples)
    )
