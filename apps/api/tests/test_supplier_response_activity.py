from dataclasses import asdict, replace
from datetime import datetime, timedelta, timezone

import pytest

from booker_api.supplier_response_activity import (
    ActivityContext,
    ChatReceipt,
    ConversationScope,
    measure_supplier_response,
)

NOW = datetime(2026, 12, 28, tzinfo=timezone.utc)
CTX = ActivityContext("venue", "profile", "supplier", NOW - timedelta(days=40), NOW)
START = NOW - timedelta(days=9)


def rows(i, lag=timedelta(minutes=12), start=START):
    scope = ConversationScope(f"c{i}", f"r{i}", "venue", "profile", "supplier", f"customer{i}", start)
    first = ChatReceipt(
        scope, f"m{i}:1", 1, start, "customer", scope.customer_org_id, f"customer-actor{i}",
        kind="chat", attributed=True, trusted_prospective=True, automated=False, attribution_conflict=False,
    )
    reply = ChatReceipt(
        scope, f"m{i}:2", 2, start + (lag or timedelta(0)), "supplier", "supplier", "worker",
        kind="chat", attributed=True, trusted_prospective=True, automated=False, attribution_conflict=False,
    )
    return (first, reply) if lag is not None else (first,)


def cohort(n=10, answers=10):
    return tuple(receipt for i in range(n) for receipt in rows(i, lag=timedelta(minutes=12) if i < answers else None))


def test_coarse_only_measured_and_input_order_independent():
    result = measure_supplier_response(CTX, tuple(reversed(cohort())))
    assert asdict(result) == {"status": "measured", "mean_bucket": "within_15_minutes"}
    assert asdict(measure_supplier_response(CTX, cohort(9))) == {
        "status": "unknown", "mean_bucket": None
    }


@pytest.mark.parametrize("answers, status", [(7, "unknown"), (8, "measured"), (0, "unknown")])
def test_matured_cohort_includes_unanswered_in_rate(answers, status):
    assert measure_supplier_response(CTX, cohort(answers=answers)).status == status


def test_mean_bucket_uses_first_reply_and_does_not_trim_valid_slow_reply():
    items = list(cohort(answers=7))
    last = rows(7, lag=timedelta(hours=6))[1]
    items.append(last)
    items.append(replace(last, receipt_id="later", sequence=3, received_at=last.received_at + timedelta(hours=4)))
    assert measure_supplier_response(CTX, tuple(items)).mean_bucket == "within_1_hour"


@pytest.mark.parametrize("offset, status", [(30, "measured"), (31, "unknown"), (7, "measured"), (6, "unknown"), (-1, "unknown")])
def test_window_inclusive_and_unmatured_ignored(offset, status):
    extra = rows(9, start=NOW - timedelta(days=offset))
    assert measure_supplier_response(CTX, cohort(9) + extra).status == status


def test_collection_epoch_required_and_both_receipts_prospective():
    assert measure_supplier_response(replace(CTX, collection_started_at=None), cohort()).status == "unknown"
    assert measure_supplier_response(replace(CTX, collection_started_at=START + timedelta(seconds=1)), cohort()).status == "unknown"
    assert measure_supplier_response(replace(CTX, collection_started_at=START), cohort()).status == "measured"


@pytest.mark.parametrize("change", [
    {"trusted_prospective": False}, {"kind": "system"}, {"attributed": False},
    {"automated": True}, {"attribution_conflict": True}, {"author_org_id": "wrong"},
    {"author_side": "customer"}, {"author_actor_id": "customer-actor7"},
    {"received_at": NOW + timedelta(seconds=1)},
    {"received_at": START - timedelta(seconds=1)},
    {"received_at": START + timedelta(days=7, seconds=1)},
    {"received_at": START.replace(tzinfo=None)},
])
def test_bad_reply_cannot_raise_reply_rate(change):
    reply = replace(rows(7)[1], **change)
    assert measure_supplier_response(CTX, cohort(answers=7) + (reply,)).status == "unknown"


def test_identical_replays_idempotent_conflicting_receipt_ambiguous():
    base = cohort()
    assert measure_supplier_response(CTX, base + (base[-1],)) == measure_supplier_response(CTX, base)
    tainted = replace(base[-1], received_at=START + timedelta(minutes=13))
    assert measure_supplier_response(CTX, base + (tainted,)).status == "unknown"


def test_duplicate_sequence_or_request_binding_is_ambiguous():
    base = cohort()
    assert measure_supplier_response(CTX, base + (replace(base[-1], receipt_id="duplicate-seq"),)).status == "unknown"
    scope = replace(base[-1].scope, conversation_id="another")
    assert measure_supplier_response(CTX, base + (replace(base[-1], scope=scope, receipt_id="different-conversation"),)).status == "unknown"


def test_mixed_profile_request_and_self_scope_not_counted():
    base = cohort(9)
    first, reply = rows(9)
    for scope in (
        replace(first.scope, profile_id="another"),
        replace(first.scope, profile_kind="artist"),
        replace(first.scope, supplier_org_id="another"),
        replace(first.scope, customer_org_id="supplier"),
    ):
        assert measure_supplier_response(CTX, base + (replace(first, scope=scope), replace(reply, scope=scope))).status == "unknown"
    assert measure_supplier_response(CTX, base + (first, replace(reply, scope=replace(first.scope, request_id="other")))).status == "unknown"


def test_counts_one_deterministic_first_matured_conversation_per_customer():
    base = cohort(10, answers=7)
    first, reply = rows(11, start=START + timedelta(hours=1))
    scope = replace(first.scope, customer_org_id="customer7")
    later_answer = (replace(first, scope=scope, author_org_id="customer7"), replace(reply, scope=scope))
    assert measure_supplier_response(CTX, base + later_answer).status == "unknown"
    first, reply = rows(12, start=START - timedelta(hours=1))
    scope = replace(first.scope, customer_org_id="customer7")
    earlier_answer = (replace(first, scope=scope, author_org_id="customer7"), replace(reply, scope=scope))
    assert measure_supplier_response(CTX, base + later_answer + earlier_answer).status == "measured"


def test_retroactive_binding_and_prebinding_receipts_cannot_be_measured():
    base = cohort(9)
    first, reply = rows(9)
    for bound in (CTX.collection_started_at - timedelta(seconds=1), START + timedelta(seconds=1)):
        scope = replace(first.scope, bound_at=bound)
        assert measure_supplier_response(CTX, base + (replace(first, scope=scope), replace(reply, scope=scope))).status == "unknown"


def test_receipt_sequence_reversal_cannot_be_rescued_by_later_valid_reply():
    base = cohort(answers=7)
    reply = rows(7)[1]
    first = rows(7)[0]
    # The receipt timestamp predates binding, but otherwise has trusted
    # prospective attribution. Skipping it and using the next reply is unsafe.
    reversed_reply = replace(reply, received_at=first.received_at - timedelta(seconds=1))
    later = replace(reply, receipt_id="later-valid", sequence=3)
    assert measure_supplier_response(CTX, base + (reversed_reply, later)).status == "unknown"


def test_later_cross_side_actor_cannot_be_counted_as_a_reply():
    base = cohort(answers=7)
    first, reply = rows(7)
    second_customer = replace(
        first, receipt_id="second-customer", sequence=2,
        received_at=first.received_at + timedelta(minutes=1),
        author_actor_id=reply.author_actor_id,
    )
    reply = replace(reply, sequence=3)
    assert measure_supplier_response(CTX, base + (second_customer, reply)).status == "unknown"


def test_receipt_sequence_reversal_after_binding_also_invalidates():
    first, reply = rows(7)
    scope = replace(first.scope, bound_at=first.received_at - timedelta(minutes=1))
    base = tuple(replace(row, scope=scope) if row.scope == first.scope else row for row in cohort(answers=7))
    reversed_reply = replace(reply, scope=scope, received_at=first.received_at - timedelta(seconds=1))
    later = replace(reply, scope=scope, receipt_id="later-valid", sequence=3)
    assert measure_supplier_response(CTX, base + (reversed_reply, later)).status == "unknown"
