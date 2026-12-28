from dataclasses import replace
from itertools import permutations

import pytest

from booker_api.event_build_preview import (
    MAX_COMPOSITIONS,
    BuildItem,
    PinnedItem,
    PlanCandidate,
    RankRequest,
    rank_plans,
)


def artist(slot, id_, amount):
    return BuildItem(slot, "artist", id_, None, amount)


def venue(id_, hall, amount):
    return BuildItem("venue", "venue", id_, hall, amount)


def request(**changes):
    return RankRequest(**{
        "required_slots": ("host", "venue"),
        "optional_slots": ("dj",),
        "slot_types": (("host", "artist"), ("venue", "venue"), ("dj", "artist")),
        "pins": (PinnedItem("venue", "venue", "v", "h"),),
        "budget_rub": 100,
        **changes,
    })


def candidate(host, price, compatibility="match", extra=None, hall="h", venue_floor=30):
    items = (artist("host", host, price), venue("v", hall, venue_floor))
    return PlanCandidate(items + ((extra,) if extra else ()), compatibility)


def test_tiers_distinct_meaningful_and_deterministic():
    cheap = candidate("a", 20, "unknown")
    better = candidate("b", 30)
    plus = candidate("b", 30, extra=artist("dj", "d", 25))
    pricey = candidate("c", 40)
    candidates = (cheap, better, plus, pricey)
    for order in permutations(candidates):
        result = rank_plans(request(), order)
        assert [p.tier for p in result] == ["economy", "optimal", "premium"]
        assert [p.known_floor_rub for p in result] == [50, 60, 85]
        assert [p.compatibility for p in result] == ["unknown", "match", "match"]
        assert all(p.unknown_cost_count == 0 for p in result)
        assert len({p.items for p in result}) == 3


def test_no_paid_upgrades_without_evidence_or_requested_extra():
    best = candidate("a", 20)
    expensive = candidate("b", 60)
    assert [p.tier for p in rank_plans(request(), (expensive, best))] == ["economy"]


def test_pinned_same_hall_and_conflict_and_budget_and_duplicates():
    good = candidate("a", 20)
    other_hall = candidate("b", 5, hall="h2")
    conflict = candidate("c", 5, "conflict")
    over = candidate("d", 90)
    same_artist_twice = candidate("e", 20, extra=artist("dj", "e", 5))
    result = rank_plans(request(), (good, other_hall, conflict, over, same_artist_twice, good))
    assert len(result) == 1
    assert result[0].items == good.items


def test_unknown_cost_is_not_zero_or_a_confirmed_total():
    unknown = candidate("a", None, venue_floor=None)
    priced = candidate("b", 50)
    assert rank_plans(request(), (unknown, priced))[0].items == priced.items
    variant = rank_plans(request(), (unknown,))[0]
    assert variant.known_floor_rub is None
    assert variant.unknown_cost_count == 2
    partial = candidate("c", 20, venue_floor=None)
    variant = rank_plans(request(), (partial,))[0]
    assert variant.known_floor_rub == 20
    assert variant.unknown_cost_count == 1


def test_extra_slots_not_requested_and_partial_roles_not_ranked():
    unrelated = candidate("a", 20, extra=artist("photo", "p", 10))
    missing = PlanCandidate((venue("v", "h", 30),), "match")
    assert rank_plans(request(), (unrelated, missing)) == ()


def test_optional_pin_must_be_retained_and_not_counted_as_premium():
    r = request(pins=request().pins + (PinnedItem("dj", "artist", "d", None),))
    base = candidate("a", 20, extra=artist("dj", "d", 5))
    assert [p.tier for p in rank_plans(r, (candidate("b", 5), base))] == ["economy"]


@pytest.mark.parametrize("price", [0, -1, True, 1.5])
def test_invalid_floor_fails_closed(price):
    with pytest.raises(ValueError):
        artist("host", "a", price)


def test_batch_bound_and_conflicting_duplicate_evidence():
    good = candidate("a", 20)
    with pytest.raises(ValueError):
        rank_plans(request(), (good,) * (MAX_COMPOSITIONS + 1))
    with pytest.raises(ValueError):
        rank_plans(request(), (good, replace(good, compatibility="unknown")))


def test_premium_requires_known_extra_cost_and_matching_composition():
    base = candidate("a", 20)
    unknown_extra = candidate("a", 20, extra=artist("dj", "d", None))
    unknown_compat = candidate("a", 20, "unknown", extra=artist("dj", "e", 5))
    alternative = candidate("b", 25, extra=artist("dj", "d", 5))
    assert rank_plans(request(), (unknown_extra,)) == ()
    assert [p.tier for p in rank_plans(
        request(), (base, unknown_extra, unknown_compat, alternative),
    )] == ["economy"]


def test_reversed_item_order_is_same_composition_not_second_variant():
    base = candidate("a", 20)
    reversed_items = replace(base, items=tuple(reversed(base.items)))
    assert rank_plans(request(), (base, reversed_items)) == rank_plans(
        request(), (reversed_items,),
    )


@pytest.mark.parametrize("changes", [
    {"required_slots": ()},
    {"optional_slots": ("host",)},
    {"budget_rub": True},
    {"budget_rub": 0},
    {"pins": (PinnedItem("other", "artist", "a", None),)},
])
def test_bad_request_rejected(changes):
    with pytest.raises(ValueError):
        request(**changes)


def test_same_venue_without_exact_hall_rejected():
    with pytest.raises(ValueError):
        venue("v", None, 30)


def test_resource_type_must_match_explicit_role_even_without_pins():
    swapped = PlanCandidate((
        BuildItem("host", "venue", "v", "h", 10),
        artist("venue", "a", 10),
    ), "match")
    assert rank_plans(request(pins=()), (swapped,)) == ()


@pytest.mark.parametrize("slot_types", [
    (("host", "artist"), ("venue", "venue"), ("host", "artist")),
    (("host", "artist"), ("venue", "venue")),
    (("host", "artist"), ("venue", "venue"), ("unknown", "artist")),
    (("host", "service"), ("venue", "venue"), ("dj", "artist")),
    (("host", "artist"), ("venue", "venue"), ("dj", "artist"), ("extra", "artist")),
    [("host", "artist"), ("venue", "venue"), ("dj", "artist")],
])
def test_bad_slot_type_mapping_rejected(slot_types):
    with pytest.raises(ValueError):
        request(slot_types=slot_types)


def test_pinned_type_incompatible_with_declared_role_rejected():
    with pytest.raises(ValueError):
        request(pins=(PinnedItem("host", "venue", "v", "h"),))


def test_opaque_labels_use_explicit_mapping_not_role_name_inference():
    r = RankRequest(
        required_slots=("venue", "artist"), optional_slots=(), pins=(), budget_rub=100,
        slot_types=(("venue", "artist"), ("artist", "venue")),
    )
    correct = PlanCandidate((
        artist("venue", "a", 20),
        BuildItem("artist", "venue", "v", "h", 30),
    ), "match")
    assert len(rank_plans(r, (correct,))) == 1
