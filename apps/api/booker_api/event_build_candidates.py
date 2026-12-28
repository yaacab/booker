"""Bound exact, already-authorized candidate combinations before evaluation.

This module does not discover suppliers or certify eligibility, category, price
or availability. A future adapter must derive immutable pools from public
server facts in the same context. It must leave an unknown applicable floor
(e.g. a venue tariff not bound to the exact hall) as None. Returned combinations
are unevaluated; never label one available without the compatibility evaluator.
"""

from dataclasses import dataclass
from itertools import product
from math import prod

from booker_api.event_build_preview import (
    MAX_COMPOSITIONS,
    MAX_ITEMS,
    BuildItem,
    PinnedItem,
    RankRequest,
    _identifier,
)

MAX_PER_SLOT = 8


class EnumerationLimitExceeded(ValueError):
    """The adapter must narrow its discovery pool and disclose incomplete search."""


@dataclass(frozen=True)
class SlotPool:
    slot: str
    items: tuple[BuildItem, ...]

    def __post_init__(self) -> None:
        if not _identifier(self.slot) or type(self.items) is not tuple:
            raise ValueError("Invalid immutable slot pool")
        if len(self.items) > MAX_PER_SLOT:
            raise EnumerationLimitExceeded("Raw slot pool exceeds preview bound")
        if not all(isinstance(item, BuildItem) and item.slot == self.slot for item in self.items):
            raise ValueError("Candidate belongs to another role slot")


def enumerate_compositions(
    request: RankRequest, pools: tuple[SlotPool, ...],
) -> tuple[tuple[BuildItem, ...], ...]:
    """Enumerate all bounded combinations, never silently truncate a product.

    Optional slots are exactly those declared in the request; an optional pin
    makes its slot mandatory. Pool order/row order cannot change output.
    If the upper bound exceeds the cap, stop before iterating the product.
    """
    if type(pools) is not tuple or len(pools) > MAX_ITEMS:
        raise ValueError("Invalid slot pool collection")
    if not all(isinstance(pool, SlotPool) for pool in pools):
        raise ValueError("Invalid slot pool collection")
    slot_types = dict(request.slot_types)
    if len(pools) != len(slot_types) or {pool.slot for pool in pools} != set(slot_types):
        raise ValueError("Expected exactly one pool per declared role slot")

    pins = {pin.slot: pin for pin in request.pins}
    required = set(request.required_slots) | set(pins)
    choices: list[tuple[BuildItem | None, ...]] = []
    for pool in sorted(pools, key=lambda p: p.slot):
        distinct: dict[PinnedItem, BuildItem] = {}
        for item in pool.items:
            if item.resource_type != slot_types[pool.slot]:
                raise ValueError("Resource type does not match declared slot")
            previous = distinct.get(item.identity)
            if previous is not None and previous != item:
                raise ValueError("Conflicting evidence for same slot candidate")
            distinct[item.identity] = item
        items = tuple(
            sorted(
                (item for item in distinct.values()
                 if pool.slot not in pins or item.identity == pins[pool.slot]),
                key=lambda item: (item.resource_id, item.hall_id or ""),
            )
        )
        choices.append(items if pool.slot in required else (None, *items))

    if prod(map(len, choices)) > MAX_COMPOSITIONS:
        raise EnumerationLimitExceeded("Composition product exceeds preview bound")

    result: list[tuple[BuildItem, ...]] = []
    for combination in product(*choices):
        items = tuple(item for item in combination if item is not None)
        identities = {(item.resource_type, item.resource_id) for item in items}
        venue_count = sum(item.resource_type == "venue" for item in items)
        if (
            not items
            or len(identities) != len(items)
            or venue_count > 1
            or len(items) - venue_count > 3
            or sum(item.from_rub for item in items if item.from_rub is not None)
            > request.budget_rub
        ):
            continue
        result.append(items)
    return tuple(result)
