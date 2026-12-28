"""Pure, bounded preview ranking over trusted, already evaluated combinations.

Not an availability checker, catalog endpoint, price calculator, quote, or
booking operation. A future adapter must bind public evidence to the exact
context before supplying combinations. Missing evidence is never a match.
"""

from dataclasses import dataclass
from typing import Literal

MAX_COMPOSITIONS = 256
MAX_ITEMS = 4

ResourceType = Literal["artist", "venue"]
Compatibility = Literal["match", "unknown", "conflict"]
Tier = Literal["economy", "optimal", "premium"]


def _identifier(value: str) -> bool:
    return type(value) is str and 0 < len(value) <= 64 and value == value.strip()


@dataclass(frozen=True)
class PinnedItem:
    slot: str
    resource_type: ResourceType
    resource_id: str
    hall_id: str | None

    def __post_init__(self) -> None:
        if not _identifier(self.slot) or not _identifier(self.resource_id):
            raise ValueError("Invalid slot/resource identity")
        if self.resource_type == "venue":
            if not _identifier(self.hall_id):
                raise ValueError("A venue must identify its exact hall")
        elif self.resource_type != "artist" or self.hall_id is not None:
            raise ValueError("Invalid artist/resource identity")


@dataclass(frozen=True)
class BuildItem(PinnedItem):
    from_rub: int | None

    def __post_init__(self) -> None:
        super().__post_init__()
        if self.from_rub is not None and (
            type(self.from_rub) is not int or not 0 < self.from_rub <= 2_147_483_647
        ):
            raise ValueError("Price floor must be a positive known integer or unknown")

    @property
    def identity(self) -> PinnedItem:
        return PinnedItem(self.slot, self.resource_type, self.resource_id, self.hall_id)


@dataclass(frozen=True)
class PlanCandidate:
    items: tuple[BuildItem, ...]
    compatibility: Compatibility

    def __post_init__(self) -> None:
        if type(self.items) is not tuple or not 0 < len(self.items) <= MAX_ITEMS:
            raise ValueError("Unexpected composition size")
        if not all(isinstance(item, BuildItem) for item in self.items):
            raise ValueError("Invalid composition item")
        if self.compatibility not in ("match", "unknown", "conflict"):
            raise ValueError("Unrecognized compatibility evidence")


@dataclass(frozen=True)
class RankRequest:
    """Slots are explicit requested role identities, not inferred catalog categories."""

    required_slots: tuple[str, ...]
    optional_slots: tuple[str, ...]
    pins: tuple[PinnedItem, ...]
    budget_rub: int
    slot_types: tuple[tuple[str, ResourceType], ...]

    def __post_init__(self) -> None:
        if type(self.required_slots) is not tuple or type(self.optional_slots) is not tuple:
            raise ValueError("Slots must be immutable")
        slots = self.required_slots + self.optional_slots
        if not self.required_slots or len(slots) > MAX_ITEMS:
            raise ValueError("Unexpected role count")
        if not all(_identifier(slot) for slot in slots) or len(set(slots)) != len(slots):
            raise ValueError("Invalid or duplicate slots")
        # Caller must bind each opaque role slot to its authoritative resource type.
        # Neither the label nor a candidate's claimed type is authoritative.
        if (
            type(self.slot_types) is not tuple
            or len(self.slot_types) != len(slots)
            or not all(
                type(entry) is tuple and len(entry) == 2
                and _identifier(entry[0]) and entry[1] in ("artist", "venue")
                for entry in self.slot_types
            )
            or {slot for slot, _ in self.slot_types} != set(slots)
        ):
            raise ValueError("Invalid or incomplete slot type mapping")
        slot_types = dict(self.slot_types)
        if type(self.budget_rub) is not int or not 0 < self.budget_rub <= 2_147_483_647:
            raise ValueError("Invalid budget")
        if type(self.pins) is not tuple or len(self.pins) > len(slots):
            raise ValueError("Invalid pins")
        if not all(
            isinstance(pin, PinnedItem) and slot_types.get(pin.slot) == pin.resource_type
            for pin in self.pins
        ):
            raise ValueError("Unexpected pin")
        if len({pin.slot for pin in self.pins}) != len(self.pins):
            raise ValueError("Duplicate pinned slot")
        if len({(pin.resource_type, pin.resource_id) for pin in self.pins}) != len(self.pins):
            raise ValueError("Duplicate pinned supplier")


@dataclass(frozen=True)
class RankedVariant:
    tier: Tier
    items: tuple[BuildItem, ...]
    compatibility: Compatibility
    known_floor_rub: int | None
    unknown_cost_count: int
    # Consumer may display only "known tariff floor"; never a final price.


def _key(items: tuple[BuildItem, ...]) -> tuple[tuple[str, str, str, str], ...]:
    return tuple((i.slot, i.resource_type, i.resource_id, i.hall_id or "") for i in items)


def _cost(candidate: PlanCandidate) -> tuple[int, int]:
    return (
        sum(item.from_rub is None for item in candidate.items),
        sum(item.from_rub for item in candidate.items if item.from_rub is not None),
    )


def _quality(candidate: PlanCandidate) -> tuple[int, int]:
    return (int(candidate.compatibility == "match"), -_cost(candidate)[0])


def rank_plans(
    request: RankRequest, candidates: tuple[PlanCandidate, ...],
) -> tuple[RankedVariant, ...]:
    """Return up to three distinct useful variants, never fill arbitrary tiers.

    Economy prefers fully priced compositions, then lowest comparable floor.
    Optimal needs a genuine improvement in evidence or cost completeness.
    Premium must include explicitly requested optional slots beyond pinned
    roles, without degrading compatibility/cost completeness of the baseline.
    """
    if type(candidates) is not tuple or len(candidates) > MAX_COMPOSITIONS:
        raise ValueError("Composition batch exceeds preview bound")

    required = set(request.required_slots) | {pin.slot for pin in request.pins}
    optional = set(request.optional_slots) - required
    allowed = required | optional
    slot_types = dict(request.slot_types)
    seen: dict[tuple[tuple[str, str, str, str], ...], PlanCandidate] = {}
    base: list[PlanCandidate] = []
    expanded: list[PlanCandidate] = []

    for row in candidates:
        items = tuple(sorted(row.items, key=lambda item: item.slot))
        row = PlanCandidate(items, row.compatibility)
        identity = _key(items)
        if identity in seen:
            if row != seen[identity]:
                raise ValueError("Conflicting evidence for identical composition")
            continue
        seen[identity] = row
        slots = {item.slot for item in items}
        resources = {(item.resource_type, item.resource_id) for item in items}
        venue_count = sum(item.resource_type == "venue" for item in items)
        if (
            len(slots) != len(items)
            or len(resources) != len(items)
            or venue_count > 1
            or len(items) - venue_count > 3
            or not required <= slots <= allowed
            or any(slot_types.get(item.slot) != item.resource_type for item in items)
            or not all(pin in {item.identity for item in items} for pin in request.pins)
            or row.compatibility == "conflict"
            or _cost(row)[1] > request.budget_rub
        ):
            continue
        (expanded if slots & optional else base).append(row)

    # Do not silently drop required roles or promote expanded-only options.
    if not base:
        return ()
    economical = min(base, key=lambda c: (*_cost(c), -_quality(c)[0], _key(c.items)))
    selected: list[tuple[Tier, PlanCandidate]] = [("economy", economical)]
    better = [candidate for candidate in base if _quality(candidate) > _quality(economical)]
    optimal = min(
        better, key=lambda c: (-_quality(c)[0], -_quality(c)[1], _cost(c)[1], _key(c.items)),
        default=None,
    )
    if optimal is not None:
        selected.append(("optimal", optimal))
    baseline = optimal or economical
    baseline_slots = {item.slot: item for item in baseline.items}
    # Premium extends the verified baseline, rather than relabelling a costly alternative.
    premium_rows = [
        c for c in expanded
        if all(item in c.items for item in baseline_slots.values())
        and c.compatibility == "match"
        and _cost(c)[0] <= _cost(baseline)[0]
    ]
    premium = min(
        premium_rows,
        key=lambda c: (-len(c.items), _cost(c)[1], _key(c.items)),
        default=None,
    )
    if premium is not None:
        selected.append(("premium", premium))
    return tuple(
        RankedVariant(tier, c.items, c.compatibility, amount or None, unknown)
        for tier, c in selected
        for unknown, amount in (_cost(c),)
    )
