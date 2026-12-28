"""Pure, non-booking evaluation of server-sanitized compatibility evidence.

Not a public endpoint. A caller must bind each observation to the exact current
public profile/hall and request context, including confirmed horizon, masked
availability and consent. Never forward private, fabricated or draft facts.
Missing public windows are unknown, not evidence that a resource is occupied.
"""
import re
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
from itertools import pairwise
from typing import Literal

State = Literal["match", "unknown", "conflict"]
Reason = Literal["recorded_match", "needs_confirmation", "recorded_conflict"]
Dimension = Literal["capacity", "interval", "assembly", "equipment"]


@dataclass(frozen=True)
class ResourceRef:
    kind: Literal["artist", "hall"]
    id: str
    venue_id: str | None = None


@dataclass(frozen=True)
class CompatibilityContext:
    venue_id: str
    hall_id: str
    guest_count: int
    starts_at: datetime
    ends_at: datetime
    now: datetime
    artist_ids: tuple[str, ...] = ()
    requires_assembly: bool = False
    requires_equipment: bool = False
    # Canonical equipment codes only; omission is not an empty requirement.
    equipment_requirements: tuple[tuple[str, int], ...] | None = None


@dataclass(frozen=True)
class PublishedWindow:
    resource: ResourceRef
    starts_at: datetime
    ends_at: datetime
    confirmed_through: datetime
    # True only after server-side public eligibility and all slot/peer mask checks.
    public_covering_window: bool


@dataclass(frozen=True)
class AssemblyWindow:
    resource: ResourceRef
    starts_at: datetime
    ends_at: datetime
    buffer_before_min: int | None
    buffer_after_min: int | None


@dataclass(frozen=True)
class EquipmentFact:
    key: str
    required_quantity: int
    provided_quantity: int | None
    # True only for an explicitly complete public inventory/negative assertion.
    complete: bool


@dataclass(frozen=True)
class CompatibilityEvidence:
    context: CompatibilityContext
    # Only explicit owner-backed recorded hall capacity, not import/default/private.
    hall_capacity: int | None = None
    hall_owner_public: bool = False
    published_windows: tuple[PublishedWindow, ...] = ()
    # Explicit own-event resource schedule (not private peer booking slots).
    assembly_windows: tuple[AssemblyWindow, ...] | None = None
    # Exact current profile/hall/tariff consented facts bound to context by adapter.
    equipment: tuple[EquipmentFact, ...] | None = None


@dataclass(frozen=True)
class CompatibilityCheck:
    dimension: Dimension
    state: State
    reason: Reason


@dataclass(frozen=True)
class CompatibilityResult:
    overall: State
    checks: tuple[CompatibilityCheck, ...]


def _aware(value: object) -> bool:
    try:
        return (
            isinstance(value, datetime) and value.utcoffset() is not None
            and value.astimezone(timezone.utc) is not None
        )
    except (ValueError, OverflowError, TypeError):
        return False


def _utc(value: datetime) -> datetime:
    return value.astimezone(timezone.utc)


def _positive(value: object) -> bool:
    return type(value) is int and 0 < value <= 2_147_483_647


def _nonnegative(value: object) -> bool:
    return type(value) is int and 0 <= value <= 2_147_483_647


def _id(value: object) -> bool:
    return isinstance(value, str) and 0 < len(value) <= 128 and value.strip() == value


def _key(value: object) -> bool:
    return isinstance(value, str) and re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", value) is not None


def _context_valid(ctx: CompatibilityContext) -> bool:
    return (
        isinstance(ctx, CompatibilityContext)
        and _id(ctx.venue_id)
        and _id(ctx.hall_id)
        and _positive(ctx.guest_count)
        and all(_aware(dt) for dt in (ctx.starts_at, ctx.ends_at, ctx.now))
        and _utc(ctx.now) < _utc(ctx.starts_at) < _utc(ctx.ends_at)
        and isinstance(ctx.artist_ids, tuple)
        and all(_id(item) for item in ctx.artist_ids)
        and len(set(ctx.artist_ids)) == len(ctx.artist_ids)
        and type(ctx.requires_assembly) is bool
        and type(ctx.requires_equipment) is bool
    )


def _resources(ctx: CompatibilityContext) -> tuple[ResourceRef, ...]:
    return (
        ResourceRef("hall", ctx.hall_id, ctx.venue_id),
        *(ResourceRef("artist", artist_id) for artist_id in ctx.artist_ids),
    )


def _dimensions(ctx: CompatibilityContext) -> tuple[Dimension, ...]:
    if not isinstance(ctx, CompatibilityContext):
        return ("capacity", "interval")
    return (
        "capacity", "interval",
        *(("assembly",) if ctx.requires_assembly is True else ()),
        *(("equipment",) if ctx.requires_equipment is True else ()),
    )


def _check(dimension: Dimension, state: State) -> CompatibilityCheck:
    reasons = {
        "match": "recorded_match", "unknown": "needs_confirmation", "conflict": "recorded_conflict",
    }
    return CompatibilityCheck(dimension, state, reasons[state])


def _result(checks: tuple[CompatibilityCheck, ...]) -> CompatibilityResult:
    states = {check.state for check in checks}
    overall = "conflict" if "conflict" in states else "unknown" if "unknown" in states else "match"
    return CompatibilityResult(overall, checks)


def _capacity(ctx: CompatibilityContext, ev: CompatibilityEvidence) -> State:
    if ev.hall_owner_public is not True or not _positive(ev.hall_capacity):
        return "unknown"
    return "match" if ev.hall_capacity >= ctx.guest_count else "conflict"


def _covers(
    ctx: CompatibilityContext,
    ev: CompatibilityEvidence,
    resource: ResourceRef,
    starts_at: datetime,
    ends_at: datetime,
) -> bool:
    if not isinstance(ev.published_windows, tuple):
        return False
    return any(
        isinstance(window, PublishedWindow)
        and window.resource == resource
        and window.public_covering_window is True
        and all(_aware(dt) for dt in (window.starts_at, window.ends_at, window.confirmed_through))
        and _utc(ctx.now) < _utc(window.starts_at) <= _utc(starts_at)
        < _utc(ends_at) <= _utc(window.ends_at)
        and _utc(window.ends_at) <= _utc(window.confirmed_through)
        for window in ev.published_windows
    )


def _interval(ctx: CompatibilityContext, ev: CompatibilityEvidence) -> State:
    return "match" if all(
        _covers(ctx, ev, resource, ctx.starts_at, ctx.ends_at)
        for resource in _resources(ctx)
    ) else "unknown"


def _assembly(ctx: CompatibilityContext, ev: CompatibilityEvidence) -> State:
    if not isinstance(ev.assembly_windows, tuple) or not ev.assembly_windows:
        return "unknown"
    resources = _resources(ctx)
    spans: dict[ResourceRef, list[tuple[datetime, datetime]]] = {}
    for window in ev.assembly_windows:
        if (
            not isinstance(window, AssemblyWindow)
            or window.resource not in resources
            or not all(_aware(dt) for dt in (window.starts_at, window.ends_at))
            or _utc(window.starts_at) >= _utc(window.ends_at)
            # Without an immutable assignment ID, only a nonempty intersection
            # of the unbuffered assignment with this event is usable evidence.
            # A broad public window or setup buffer cannot bind another event.
            or _utc(window.starts_at) >= _utc(ctx.ends_at)
            or _utc(window.ends_at) <= _utc(ctx.starts_at)
            or not _nonnegative(window.buffer_before_min)
            or not _nonnegative(window.buffer_after_min)
        ):
            return "unknown"
        try:
            start = _utc(window.starts_at) - timedelta(minutes=window.buffer_before_min)
            end = _utc(window.ends_at) + timedelta(minutes=window.buffer_after_min)
        except (OverflowError, ValueError):
            return "unknown"
        if start <= _utc(ctx.now):
            return "unknown"
        spans.setdefault(window.resource, []).append((start, end))
    for own_spans in spans.values():
        ordered = sorted(own_spans)
        if any(start < prev_end for (_, prev_end), (start, _) in pairwise(ordered)):
            return "conflict"
    # Missing resource schedule or expanded interval coverage is not publication of a conflict.
    if any(resource not in spans for resource in resources):
        return "unknown"
    if any(
        not _covers(ctx, ev, resource, start, end)
        for resource, own_spans in spans.items() for start, end in own_spans
    ):
        return "unknown"
    return "match"


def _equipment(ctx: CompatibilityContext, ev: CompatibilityEvidence) -> State:
    required = ctx.equipment_requirements
    if not isinstance(required, tuple) or not required or not isinstance(ev.equipment, tuple):
        return "unknown"
    needs: dict[str, int] = {}
    for item in required:
        if (
            not isinstance(item, tuple) or len(item) != 2 or not _key(item[0])
            or not _positive(item[1]) or item[0] in needs
        ):
            return "unknown"
        needs[item[0]] = item[1]
    facts: dict[str, EquipmentFact] = {}
    for fact in ev.equipment:
        if (
            not isinstance(fact, EquipmentFact)
            or not _key(fact.key)
            or fact.key not in needs
            or fact.key in facts
            or not _positive(fact.required_quantity)
            or fact.required_quantity != needs[fact.key]
            or type(fact.complete) is not bool
            or (fact.provided_quantity is not None and not _nonnegative(fact.provided_quantity))
        ):
            return "unknown"
        facts[fact.key] = fact
    if any(
        fact.complete is True and fact.provided_quantity is not None
        and fact.provided_quantity < needs[key]
        for key, fact in facts.items()
    ):
        return "conflict"
    if any(
        key not in facts or facts[key].provided_quantity is None
        or facts[key].provided_quantity < qty
        for key, qty in needs.items()
    ):
        return "unknown"
    return "match"


def _normalized_context(ctx: CompatibilityContext) -> CompatibilityContext:
    return replace(ctx, starts_at=_utc(ctx.starts_at), ends_at=_utc(ctx.ends_at), now=_utc(ctx.now))


def evaluate_compatibility(
    context: CompatibilityContext, evidence: CompatibilityEvidence,
) -> CompatibilityResult:
    """Compare only facts bound to this exact public candidate and explicit time range."""
    dimensions = _dimensions(context)
    if (
        not _context_valid(context)
        or not isinstance(evidence, CompatibilityEvidence)
        or not _context_valid(evidence.context)
        or _normalized_context(evidence.context) != _normalized_context(context)
    ):
        return _result(tuple(_check(dimension, "unknown") for dimension in dimensions))
    evaluators = {
        "capacity": _capacity, "interval": _interval, "assembly": _assembly, "equipment": _equipment,
    }
    return _result(tuple(
        _check(dimension, evaluators[dimension](context, evidence)) for dimension in dimensions
    ))
