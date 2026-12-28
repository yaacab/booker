from dataclasses import replace
from datetime import datetime, timedelta, timezone

import pytest

from booker_api.event_compatibility import (
    AssemblyWindow,
    CompatibilityContext,
    CompatibilityEvidence,
    EquipmentFact,
    PublishedWindow,
    ResourceRef,
    evaluate_compatibility,
)

MSK = timezone(timedelta(hours=3))
NOW = datetime(2026, 12, 28, 12, tzinfo=MSK)
START = datetime(2027, 1, 1, 23, tzinfo=MSK)
END = START + timedelta(hours=2)
HALL = ResourceRef("hall", "h1", "v1")
ARTIST = ResourceRef("artist", "a1")
CTX = CompatibilityContext("v1", "h1", 50, START, END, NOW, ("a1",))


def win(resource, starts_at=START, ends_at=END):
    return PublishedWindow(resource, starts_at, ends_at, END + timedelta(days=1), True)


def evidence(ctx=CTX, **kwargs):
    base = CompatibilityEvidence(ctx, 50, True, (win(HALL), win(ARTIST)))
    return replace(base, **kwargs)


def states(ctx=CTX, ev=None):
    result = evaluate_compatibility(ctx, evidence(ctx) if ev is None else ev)
    return result.overall, {c.dimension: c.state for c in result.checks}


def test_exact_hall_and_cross_midnight_interval_match():
    assert states() == ("match", {"capacity": "match", "interval": "match"})
    utc_ctx = replace(CTX, starts_at=START.astimezone(timezone.utc), ends_at=END.astimezone(timezone.utc))
    assert states(utc_ctx, evidence())[0] == "match"


def test_same_venue_different_hall_never_supplies_window():
    assert states(ev=evidence(published_windows=(win(ResourceRef("hall", "h2", "v1")), win(ARTIST))))[0] == "unknown"
    assert states(ev=evidence(published_windows=(win(ResourceRef("hall", "h1", "foreign")), win(ARTIST))))[0] == "unknown"


@pytest.mark.parametrize("cap,owner,expected", [(49,True,"conflict"), (None,True,"unknown"),
    (50,False,"unknown"), (0,True,"unknown"), (True,True,"unknown")])
def test_recorded_capacity(cap, owner, expected):
    assert states(ev=evidence(hall_capacity=cap,hall_owner_public=owner))[1]["capacity"] == expected


@pytest.mark.parametrize("window", [
    PublishedWindow(HALL, START, END, END, False),
    PublishedWindow(HALL, START, END, END - timedelta(minutes=1), True),
    PublishedWindow(HALL, START, END - timedelta(minutes=1), END, True),
    PublishedWindow(HALL, START.replace(tzinfo=None), END, END, True),
])
def test_missing_or_unproven_public_window_is_unknown(window):
    res = evaluate_compatibility(CTX, evidence(published_windows=(window, win(ARTIST))))
    assert res.overall == "unknown" and res.checks[1].reason == "needs_confirmation"


def test_multiple_partial_windows_do_not_union():
    mid = START + timedelta(hours=1)
    assert states(ev=evidence(published_windows=(win(HALL, START, mid), win(HALL, mid, END), win(ARTIST))))[0] == "unknown"


@pytest.mark.parametrize("ctx", [
    replace(CTX, starts_at=END, ends_at=START),
    replace(CTX, starts_at=START.replace(tzinfo=None)),
    replace(CTX, now=START),
    replace(CTX, guest_count=True),
    replace(CTX, hall_id=""),
    replace(CTX, artist_ids=("a1","a1")),
])
def test_malformed_context_is_unknown(ctx):
    assert states(ctx, evidence(ctx))[0] == "unknown"


def test_stale_context_cannot_match():
    assert states(replace(CTX, guest_count=49), evidence())[0] == "unknown"


def test_schedule_buffer_overlap_and_exact_abutment():
    ctx = replace(CTX, requires_assembly=True)
    mid = START + timedelta(hours=1)
    windows = (AssemblyWindow(HALL, START, mid, 0, 0),
        AssemblyWindow(HALL, mid, END, 0, 0),
        AssemblyWindow(ARTIST, START, END, 0, 0))
    assert states(ctx, evidence(ctx, assembly_windows=windows))[0] == "match"
    occupied = (replace(windows[0], buffer_after_min=1), *windows[1:])
    assert states(ctx, evidence(ctx, assembly_windows=occupied))[0] == "conflict"
    incomplete = (replace(windows[0], buffer_after_min=None), *windows[1:])
    assert states(ctx, evidence(ctx, assembly_windows=incomplete))[0] == "unknown"
    expanded = (replace(windows[0], buffer_before_min=1), *windows[1:])
    assert states(ctx, evidence(ctx, assembly_windows=expanded))[0] == "unknown"


def test_equipment_exact_requirements_no_invented_inventory():
    ctx = replace(CTX, requires_equipment=True, equipment_requirements=(("mic", 2), ("light", 1)))
    one = (EquipmentFact("mic", 2, 2, True),)
    assert states(ctx, evidence(ctx,equipment=one))[0] == "unknown"
    two = (*one, EquipmentFact("light", 1, 1, False))
    assert states(ctx, evidence(ctx,equipment=two))[0] == "match"
    lack = (*one, EquipmentFact("light", 1, 0, True))
    assert states(ctx, evidence(ctx,equipment=lack))[0] == "conflict"
    unconfirmed = (*one, EquipmentFact("light", 1, 0, False))
    assert states(ctx,evidence(ctx,equipment=unconfirmed))[0] == "unknown"
    duplicate = (*two, EquipmentFact("light", 1, 0, True))
    assert states(ctx,evidence(ctx,equipment=duplicate))[0] == "unknown"


def test_conflict_precedence_but_no_private_reason():
    ctx = replace(CTX, requires_equipment=True)
    res = evaluate_compatibility(ctx, evidence(ctx,hall_capacity=49,published_windows=()))
    assert res.overall == "conflict"
    assert [c.reason for c in res.checks] == ["recorded_conflict","needs_confirmation","needs_confirmation"]


def test_mixed_offset_fall_back_fold_is_not_same_instant():
    from zoneinfo import ZoneInfo
    tz = ZoneInfo("America/New_York")
    first = datetime(2027, 11, 7, 1, 15, tzinfo=tz, fold=0)
    second = first.replace(fold=1)
    ctx = replace(CTX, starts_at=first, ends_at=first + timedelta(hours=2))
    other = replace(ctx, starts_at=second)
    assert states(ctx, evidence(other))[1]["capacity"] == "unknown"


def test_invalid_or_unrelated_equipment_requirement_never_guessed():
    ctx = replace(CTX, requires_equipment=True, equipment_requirements=(("sound", 1),))
    for fact in (
        EquipmentFact("sound", True, 1, True),
        EquipmentFact("sound", 1, -1, True),
        EquipmentFact("sound", 1, None, True),
        EquipmentFact("speaker", 1, 1, True),
        EquipmentFact("sound", 2, 1, True),
    ):
        assert states(ctx, evidence(ctx, equipment=(fact,)))[0] == "unknown"


def test_assembly_windows_for_wrong_resource_never_confirm():
    ctx = replace(CTX, requires_assembly=True)
    windows = (AssemblyWindow(ResourceRef("hall", "h2", "v1"), START, END, 0, 0),
        AssemblyWindow(ARTIST, START, END, 0, 0))
    assert states(ctx, evidence(ctx, assembly_windows=windows))[0] == "unknown"


def test_unrelated_schedule_cannot_match_broad_public_window():
    ctx = replace(CTX, requires_assembly=True)
    broad_end = END + timedelta(days=3)
    broad = tuple(
        PublishedWindow(resource, START, broad_end, broad_end, True)
        for resource in (HALL, ARTIST)
    )
    later = (
        AssemblyWindow(HALL, START + timedelta(days=1), END + timedelta(days=1), 0, 0),
        AssemblyWindow(ARTIST, START + timedelta(days=1), END + timedelta(days=1), 0, 0),
    )
    assert states(ctx, evidence(ctx, published_windows=broad, assembly_windows=later))[1]["assembly"] == "unknown"
    partly_unrelated = (replace(later[0], starts_at=START, ends_at=END), later[1])
    assert states(ctx, evidence(ctx, published_windows=broad, assembly_windows=partly_unrelated))[1]["assembly"] == "unknown"


def test_buffer_only_intersection_does_not_bind_assignment_to_event():
    ctx = replace(CTX, requires_assembly=True)
    broad = tuple(
        PublishedWindow(resource, START - timedelta(hours=2), END + timedelta(hours=2), END + timedelta(hours=2), True)
        for resource in (HALL, ARTIST)
    )
    spans = (
        AssemblyWindow(HALL, START, END, 0, 0),
        AssemblyWindow(ARTIST, END, END + timedelta(minutes=30), 1, 0),
    )
    assert states(ctx, evidence(ctx, published_windows=broad, assembly_windows=spans))[1]["assembly"] == "unknown"


def test_unrelated_extra_schedule_does_not_invent_event_conflict():
    ctx = replace(CTX, requires_assembly=True)
    broad_end = END + timedelta(days=3)
    broad = tuple(
        PublishedWindow(resource, START, broad_end, broad_end, True)
        for resource in (HALL, ARTIST)
    )
    extra = (
        AssemblyWindow(HALL, START, END, 0, 0),
        AssemblyWindow(ARTIST, START, END, 0, 0),
        AssemblyWindow(HALL, START + timedelta(days=1), END + timedelta(days=1), 0, 0),
        AssemblyWindow(HALL, START + timedelta(days=1, minutes=1), END + timedelta(days=1), 0, 0),
    )
    assert states(ctx, evidence(ctx, published_windows=broad, assembly_windows=extra))[1]["assembly"] == "unknown"
