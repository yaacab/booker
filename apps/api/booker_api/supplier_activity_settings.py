"""Private consent/settings transition; no persistence or authorization claims.

A future endpoint must resolve the exact profile/org and active membership in
its transaction, then atomically compare the stored revision and write the
proposed replacement. A returned transition is not evidence that a DB CAS
succeeded. No caller-supplied policy approval, identity or entitlement is trusted.
"""

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Literal
from uuid import UUID, uuid4

ProfileKind = Literal["artist", "venue"]


@dataclass(frozen=True)
class ActivityProfile:
    kind: ProfileKind
    profile_id: str
    organization_id: str


@dataclass(frozen=True)
class ActivityAuthority:
    """Trusted adapter snapshot, not a request DTO."""

    scope: ActivityProfile
    role: str
    active_membership: bool


@dataclass(frozen=True)
class ActivitySettings:
    scope: ActivityProfile
    enabled: bool = False
    revision: str | None = None
    policy_version: str | None = None
    collection_started_at: datetime | None = None
    collection_epoch_id: str | None = None


@dataclass(frozen=True)
class CollectionBinding:
    """Stable private cohort identity, separate from a mutable settings CAS token."""

    epoch_id: str
    started_at: datetime


@dataclass(frozen=True)
class ActivityCommand:
    enabled: bool
    expected_revision: str | None
    accepted_policy_version: str | None = None


@dataclass(frozen=True)
class ActivityTransition:
    status: Literal["applied", "invalid", "forbidden", "conflict", "policy_required"]
    state: ActivitySettings | None = None


def _identifier(value: object, max_length: int = 36) -> bool:
    return isinstance(value, str) and 1 <= len(value) <= max_length and value.strip() == value


def _scope_valid(scope: ActivityProfile) -> bool:
    return (
        scope.kind in ("artist", "venue")
        and _identifier(scope.profile_id)
        and _identifier(scope.organization_id)
    )


def _instant(value: datetime | None) -> datetime | None:
    if not isinstance(value, datetime) or value.tzinfo is None:
        return None
    try:
        if value.utcoffset() is None:
            return None
        return value.astimezone(timezone.utc)
    except (OverflowError, ValueError):
        return None


def _revision_valid(value: object) -> bool:
    if not isinstance(value, str) or len(value) != 36:
        return False
    try:
        parsed = UUID(value)
    except ValueError:
        return False
    return parsed.version == 4 and str(parsed) == value


def _state_valid(state: ActivitySettings) -> bool:
    if not _scope_valid(state.scope) or type(state.enabled) is not bool:
        return False
    if state.revision is not None and not _revision_valid(state.revision):
        return False
    if not state.enabled:
        return (
            state.policy_version is None
            and state.collection_started_at is None
            and state.collection_epoch_id is None
        )
    return (
        state.revision is not None
        and _revision_valid(state.collection_epoch_id)
        and state.collection_epoch_id != state.revision
        and _identifier(state.policy_version, 128)
        and _instant(state.collection_started_at) is not None
    )


def effective_collection_binding(
    state: ActivitySettings, *, approved_policy_version: str | None
) -> CollectionBinding | None:
    """Effective private consent binding; invalid or outdated policy fails closed."""
    if (
        not _state_valid(state)
        or not state.enabled
        or not _identifier(approved_policy_version, 128)
        or approved_policy_version != state.policy_version
    ):
        return None
    instant = _instant(state.collection_started_at)
    if instant is None or state.collection_epoch_id is None:
        return None
    return CollectionBinding(state.collection_epoch_id, instant)


def collection_epoch(
    state: ActivitySettings, *, approved_policy_version: str | None
) -> datetime | None:
    """Timestamp compatibility helper; future receipts must bind the epoch ID too."""
    binding = effective_collection_binding(state, approved_policy_version=approved_policy_version)
    return binding.started_at if binding else None


def transition_activity_settings(
    target: ActivityProfile,
    current: ActivitySettings,
    authority: ActivityAuthority,
    command: ActivityCommand,
    *,
    approved_policy_version: str | None,
    now: datetime,
) -> ActivityTransition:
    """Propose an immutable revisioned update after trusted scope/CAS checks.

    Hide needs neither an accepted policy nor a subscription. Reconsent with
    a different policy or after a revocation starts a fresh server epoch.
    """
    if (
        not _scope_valid(target)
        or current.scope != target
        or authority.scope != target
        or authority.role not in ("owner", "admin")
        or authority.active_membership is not True
    ):
        return ActivityTransition("forbidden")
    if type(command.enabled) is not bool:
        return ActivityTransition("invalid")
    # A missing revision is valid only for the pristine, never-written
    # default. A corrupt revision needs secured operator recovery; do not
    # bypass compare-and-swap even to repair malformed consent fields.
    if current.revision is None and not _state_valid(current):
        return ActivityTransition("invalid")
    if current.revision is not None and not _revision_valid(current.revision):
        return ActivityTransition("invalid")
    if command.expected_revision is not None and not _revision_valid(command.expected_revision):
        return ActivityTransition("invalid")
    if command.expected_revision != current.revision:
        return ActivityTransition("conflict")

    if not command.enabled:
        return ActivityTransition(
            "applied", ActivitySettings(target, revision=str(uuid4()))
        )

    if not _state_valid(current):
        return ActivityTransition("invalid")
    if (
        not _identifier(approved_policy_version, 128)
        or command.accepted_policy_version != approved_policy_version
    ):
        return ActivityTransition("policy_required")
    instant = _instant(now)
    previous = effective_collection_binding(current, approved_policy_version=approved_policy_version)
    current_epoch = _instant(current.collection_started_at)
    if instant is None or (current_epoch is not None and instant < current_epoch):
        return ActivityTransition("invalid")
    return ActivityTransition(
        "applied",
        ActivitySettings(
            target,
            enabled=True,
            revision=str(uuid4()),
            policy_version=approved_policy_version,
            collection_started_at=previous.started_at if previous is not None else instant,
            collection_epoch_id=previous.epoch_id if previous is not None else str(uuid4()),
        ),
    )
