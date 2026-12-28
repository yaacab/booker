from itertools import permutations

import pytest

from booker_api.event_build_candidates import (
    MAX_PER_SLOT,
    EnumerationLimitExceeded,
    SlotPool,
    enumerate_compositions,
)
from booker_api.event_build_preview import BuildItem, PinnedItem, RankRequest


def artist(slot, id_, amount):
    return BuildItem(slot, "artist", id_, None, amount)


def venue(id_, hall, amount):
    return BuildItem("v", "venue", id_, hall, amount)


def request(**changes):
    return RankRequest(**{
        "required_slots": ("host", "v"),
        "optional_slots": ("dj",),
        "pins": (),
        "budget_rub": 100,
        "slot_types": (("host", "artist"), ("v", "venue"), ("dj", "artist")),
        **changes,
    })


def test_explicit_optional_and_deterministic_order():
    host_a = artist("host", "a", 20)
    host_b = artist("host", "b", 30)
    venue_a = venue("v1", "hall", None)
    dj = artist("dj", "d", 10)
    pools = (SlotPool("host", (host_b, host_a)), SlotPool("v", (venue_a,)),
             SlotPool("dj", (dj,)))
    result = enumerate_compositions(request(), pools)
    assert len(result) == 4
    assert {frozenset(c) for c in result} == {
        frozenset((host_a, venue_a)), frozenset((host_b, venue_a)),
        frozenset((host_a, venue_a, dj)), frozenset((host_b, venue_a, dj)),
    }
    for order in permutations(pools):
        reversed_items = tuple(SlotPool(p.slot, tuple(reversed(p.items))) for p in order)
        assert enumerate_compositions(request(), reversed_items) == result


def test_exact_pins_required_even_if_optional():
    host = artist("host", "a", 20)
    v = venue("v1", "exact", None)
    dj = artist("dj", "d", 10)
    r = request(pins=(PinnedItem("v", "venue", "v1", "exact"),
                      PinnedItem("dj", "artist", "d", None)))
    pools = (
        SlotPool("host", (host,)), SlotPool("v", (venue("v1", "other", None), v)),
        SlotPool("dj", (artist("dj", "other", 1), dj)),
    )
    assert enumerate_compositions(r, pools) == ((dj, host, v),)
    assert enumerate_compositions(r, (
        pools[0], SlotPool("v", (venue("v1", "other", None),)), pools[2],
    )) == ()


def test_dedup_conflicting_identity_and_duplicate_supplier_exclusion():
    host = artist("host", "a", 20)
    v = venue("v1", "h", 10)
    same_dj = artist("dj", "a", 1)
    pools = (SlotPool("host", (host, host)), SlotPool("v", (v,)),
             SlotPool("dj", (same_dj,)))
    assert enumerate_compositions(request(), pools) == ((host, v),)
    with pytest.raises(ValueError):
        enumerate_compositions(request(), (
            SlotPool("host", (host, artist("host", "a", 21))), pools[1], pools[2],
        ))


def test_wrong_role_and_undeclared_or_duplicate_pools_fail_closed():
    pools = (SlotPool("host", (BuildItem("host", "venue", "v1", "h", 10),)),
             SlotPool("v", (venue("v2", "h", 10),)), SlotPool("dj", ()))
    with pytest.raises(ValueError):
        enumerate_compositions(request(), pools)
    good = (SlotPool("host", (artist("host", "a", 10),)), pools[1], pools[2])
    for bad in (good[:2], good + (SlotPool("unknown", ()),), (good[0], good[0], good[2])):
        with pytest.raises(ValueError):
            enumerate_compositions(request(), bad)
    with pytest.raises(ValueError):
        SlotPool("host", (artist("dj", "a", 10),))


def test_known_budget_floor_only_and_empty_required():
    h = artist("host", "a", 95)
    v = venue("v1", "h", None)
    pools = (SlotPool("host", (h,)), SlotPool("v", (v,)),
             SlotPool("dj", (artist("dj", "d", 10),)))
    assert enumerate_compositions(request(), pools) == ((h, v),)
    assert enumerate_compositions(request(), (SlotPool("host", ()), *pools[1:])) == ()


def test_bounds_reject_before_cartesian_product():
    with pytest.raises(EnumerationLimitExceeded):
        SlotPool("host", tuple(artist("host", str(i), 1) for i in range(MAX_PER_SLOT + 1)))
    pools = (
        SlotPool("host", tuple(artist("host", f"a{i}", 1) for i in range(MAX_PER_SLOT))),
        SlotPool("v", tuple(venue(f"v{i}", "h", None) for i in range(MAX_PER_SLOT))),
        SlotPool("dj", tuple(artist("dj", f"d{i}", 1) for i in range(MAX_PER_SLOT))),
    )
    with pytest.raises(EnumerationLimitExceeded):
        enumerate_compositions(request(), pools)
