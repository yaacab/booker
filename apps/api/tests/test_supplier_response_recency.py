from dataclasses import asdict, replace
from datetime import timedelta

from test_supplier_response_activity import CTX, NOW, cohort, rows

from booker_api.supplier_response_recency import measure_supplier_response_recency

# The latest possible snapshot is midnight of yesterday UTC, not an
# arbitrary caller-selected instant. The adapter has to query as of that cut.
SNAPSHOT = NOW - timedelta(days=1)


def measure(receipts, *, opt_in=True, context=CTX):
    return measure_supplier_response_recency(context, receipts, display_opt_in=opt_in)


def recent(i=11, age=timedelta(days=2)):
    return rows(i, start=SNAPSHOT - age, lag=timedelta(minutes=1))


def test_absent_by_default_and_requires_effective_collection_epoch():
    assert asdict(measure_supplier_response_recency(CTX, cohort())) == {"recent_bucket": None}
    assert measure(cohort() + recent(), opt_in=False).recent_bucket is None
    assert measure(cohort() + recent(), context=replace(CTX, collection_started_at=None)).recent_bucket is None
    assert measure(cohort(9) + recent()).recent_bucket is None
    assert measure(cohort(answers=7) + recent()).recent_bucket is None


def test_output_only_delayed_coarse_bucket():
    assert asdict(measure(cohort() + recent())) == {"recent_bucket": "within_3_days"}
    assert measure(cohort() + recent(), context=replace(CTX, now=NOW + timedelta(hours=12))) == measure(cohort() + recent())
    assert measure(cohort()).recent_bucket == "within_30_days"


def test_future_or_post_snapshot_receipts_do_not_create_recent_bucket():
    base = cohort()
    after_cut = recent(age=timedelta(seconds=-1))
    future = recent(age=timedelta(days=-3))
    assert measure(base + after_cut).recent_bucket == "within_30_days"
    assert measure(base + future).recent_bucket == "within_30_days"


def test_recency_excludes_conflicting_receipts_and_cross_side_actors():
    base = cohort()
    first, reply = recent()
    variant = replace(reply, received_at=first.received_at - timedelta(seconds=1))
    assert measure(base + (first, variant)).recent_bucket == "within_30_days"
    second = replace(first, sequence=2, receipt_id="other-side",
                     author_actor_id=reply.author_actor_id)
    assert measure(base + (first, second, replace(reply, sequence=3))).recent_bucket == "within_30_days"
    assert measure(base + (first, replace(reply, automated=True))).recent_bucket == "within_30_days"
    assert measure(base + (first, replace(reply, attribution_conflict=True))).recent_bucket == "within_30_days"


def test_no_recency_from_unprompted_or_consecutive_supplier_messages():
    first, reply = recent(age=timedelta(days=5))
    late = replace(reply, sequence=3, receipt_id="unprompted-followup", received_at=SNAPSHOT - timedelta(hours=1))
    assert measure(cohort() + (first, reply, late)).recent_bucket == "within_7_days"
    customer = replace(first, sequence=3, receipt_id="new-customer", received_at=SNAPSHOT - timedelta(hours=2))
    followup = replace(late, sequence=4)
    assert measure(cohort() + (first, reply, customer, followup)).recent_bucket == "within_3_days"


def test_wrong_profile_and_duplicate_sequence_do_not_contribute():
    first, reply = recent()
    wrong = replace(first.scope, profile_id="another")
    assert measure(cohort() + (replace(first, scope=wrong), replace(reply, scope=wrong))).recent_bucket == "within_30_days"
    duplicate = replace(reply, receipt_id="duplicate")
    assert measure(cohort() + (first, reply, duplicate)).recent_bucket == "within_30_days"
