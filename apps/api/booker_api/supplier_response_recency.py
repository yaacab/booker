"""Private, explicitly opted-in coarse recency; no public projection or storage."""

from dataclasses import dataclass, replace
from datetime import timedelta
from typing import Literal

from booker_api.supplier_response_activity import (
    ActivityContext,
    ChatReceipt,
    _instant,
    _validated_conversations,
    measure_supplier_response,
)

RecentBucket = Literal["within_3_days", "within_7_days", "within_30_days"]


@dataclass(frozen=True)
class SupplierResponseRecency:
    recent_bucket: RecentBucket | None = None


_ABSENT = SupplierResponseRecency()


def measure_supplier_response_recency(
    context: ActivityContext,
    receipts: tuple[ChatReceipt, ...],
    *,
    display_opt_in: bool = False,
) -> SupplierResponseRecency:
    """Return a bucket as of a completed, delayed UTC daily cut.

    The caller must be a trusted private adapter, verify actual consent/epoch
    and independent display opt-in, and read the complete bounded receipt set
    as of that cut. The pure helper rejects later trusted receipts as invalid
    for the snapshot; it never exposes timestamps, counts, IDs, online state,
    or minute-level presence. Future public use requires separate approval and
    an immutable delayed daily snapshot, not an on-demand query.
    """
    now = _instant(context.now)
    if display_opt_in is not True or now is None:
        return _ABSENT
    try:
        # Minimum 24h delay, fixed UTC boundary for all reads on a given day.
        cut = now.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=1)
    except OverflowError:
        return _ABSENT
    snapshot = replace(context, now=cut)
    if measure_supplier_response(snapshot, receipts).status != "measured":
        return _ABSENT

    latest = None
    for _, stream in _validated_conversations(snapshot, receipts):
        waiting_for_reply = False
        for row, instant in stream:
            if row.author_side == "customer":
                waiting_for_reply = True
            elif waiting_for_reply:
                # A first supplier chat after a customer turn is a reply;
                # consecutive supplier-only followups cannot refresh activity.
                if latest is None or instant > latest:
                    latest = instant
                waiting_for_reply = False
    if latest is None:
        return _ABSENT
    age = cut - latest
    if age <= timedelta(days=3):
        return SupplierResponseRecency("within_3_days")
    if age <= timedelta(days=7):
        return SupplierResponseRecency("within_7_days")
    if age <= timedelta(days=30):
        return SupplierResponseRecency("within_30_days")
    return _ABSENT
