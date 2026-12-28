from dataclasses import replace
from datetime import datetime, timedelta, timezone

import pytest

from booker_api.supplier_activity_settings import (
    ActivityAuthority,
    ActivityCommand,
    ActivityProfile,
    ActivitySettings,
    collection_epoch,
    transition_activity_settings,
)

NOW = datetime(2026, 12, 28, tzinfo=timezone.utc)
PROFILE = ActivityProfile("venue", "profile-1", "supplier")
AUTHORITY = ActivityAuthority(PROFILE, "owner", True)
POLICY = "reviewed-policy-v1"
DEFAULT = ActivitySettings(PROFILE)


def change(state=DEFAULT, command=None, *, target=PROFILE, authority=AUTHORITY, now=NOW, policy=POLICY):
    return transition_activity_settings(
        target, state, authority,
        command or ActivityCommand(True, state.revision, policy),
        approved_policy_version=policy, now=now,
    )


def test_default_off_and_server_policy_explicit_consent_required():
    assert collection_epoch(DEFAULT, approved_policy_version=POLICY) is None
    assert change(policy=None).status == "policy_required"
    assert change(command=ActivityCommand(True, None, "wrong")).status == "policy_required"
    assert change(command=ActivityCommand(True, None, None)).status == "policy_required"
    consent = change()
    assert consent.status == "applied"
    assert consent.state.enabled is True and consent.state.policy_version == POLICY
    assert collection_epoch(consent.state, approved_policy_version=POLICY) == NOW
    assert consent.state.revision is not None
    assert collection_epoch(consent.state, approved_policy_version="reviewed-v2") is None


@pytest.mark.parametrize("role,active", [
    ("manager", True), ("viewer", True), ("support", True), ("owner", False), ("admin", False),
])
def test_role_and_membership_denied_no_new_state(role, active):
    assert change(authority=ActivityAuthority(PROFILE, role, active)).status == "forbidden"
    assert change(authority=ActivityAuthority(PROFILE, role, active)).state is None


@pytest.mark.parametrize("other", [
    ActivityProfile("venue", "profile-1", "other-org"),
    ActivityProfile("venue", "profile-2", "supplier"),
    ActivityProfile("artist", "profile-1", "supplier"),
])
def test_exact_scope_required(other):
    assert change(authority=ActivityAuthority(other, "owner", True)).status == "forbidden"
    assert change(target=other, authority=ActivityAuthority(other, "owner", True)).status == "forbidden"


def test_revoke_free_and_aba_replay_rejected():
    enabled = change().state
    hidden = change(enabled, ActivityCommand(False, enabled.revision, None), policy=None).state
    assert hidden.enabled is False and hidden.collection_started_at is None and hidden.policy_version is None
    assert hidden.revision != enabled.revision
    assert collection_epoch(hidden, approved_policy_version=POLICY) is None
    stale = change(hidden, ActivityCommand(True, enabled.revision, POLICY))
    assert stale.status == "conflict" and stale.state is None
    reenrolled = change(hidden, now=NOW + timedelta(days=1)).state
    assert reenrolled.revision != hidden.revision
    assert reenrolled.collection_started_at == NOW + timedelta(days=1)
    assert change(reenrolled, ActivityCommand(False, enabled.revision, None)).status == "conflict"


def test_policy_rotation_requires_fresh_epoch_and_repeat_same_policy_preserves_epoch():
    state = change().state
    later = NOW + timedelta(hours=1)
    repeated = change(state, now=later).state
    assert repeated.collection_started_at == NOW and repeated.revision != state.revision
    rotated = change(repeated, now=later, policy="reviewed-v2").state
    assert rotated.collection_started_at == later and rotated.policy_version == "reviewed-v2"


def test_stale_initial_revision_and_malformed_input_fail_closed():
    enabled = change().state
    assert change(enabled, ActivityCommand(False, None, None)).status == "conflict"
    assert change(command=ActivityCommand("false", None, None)).status == "invalid"
    assert change(now=NOW.replace(tzinfo=None)).status == "invalid"
    assert collection_epoch(replace(enabled, collection_started_at=None), approved_policy_version=POLICY) is None
    assert collection_epoch(replace(enabled, revision=None), approved_policy_version=POLICY) is None
    assert change(replace(enabled, collection_started_at=None)).status == "invalid"


def test_admin_can_hide_without_policy():
    state = change().state
    hidden = change(state, ActivityCommand(False, state.revision, None),
                    authority=ActivityAuthority(PROFILE, "admin", True), policy=None)
    assert hidden.status == "applied" and hidden.state.enabled is False


def test_repeated_hide_rotates_revision_and_does_not_depend_on_time_or_accepted_policy():
    state = change(DEFAULT, ActivityCommand(False, None, None), now=NOW.replace(tzinfo=None), policy=None).state
    again = change(state, ActivityCommand(False, state.revision, "old-policy"), policy=None).state
    assert state.enabled is False and again.enabled is False and again.revision != state.revision
    assert change(again, ActivityCommand(True, state.revision, POLICY)).status == "conflict"


def test_retrograde_server_clock_never_enables_or_reconsents():
    state = change().state
    assert change(state, now=NOW - timedelta(seconds=1), policy="reviewed-v2").status == "invalid"


def test_collection_identity_independent_from_cas_and_rotates_even_same_clock():
    from booker_api.supplier_activity_settings import effective_collection_binding

    enabled = change().state
    original = effective_collection_binding(enabled, approved_policy_version=POLICY)
    assert original.epoch_id != enabled.revision and original.started_at == NOW
    repeated = change(enabled).state
    assert repeated.revision != enabled.revision
    assert effective_collection_binding(repeated, approved_policy_version=POLICY) == original
    rotated = change(repeated, policy="reviewed-v2").state
    assert rotated.collection_started_at == original.started_at
    assert rotated.collection_epoch_id != original.epoch_id
    hidden = change(rotated, ActivityCommand(False, rotated.revision), policy=None).state
    assert hidden.collection_epoch_id is None
    reenrolled = change(hidden, policy="reviewed-v2").state
    assert reenrolled.collection_epoch_id not in (original.epoch_id, rotated.collection_epoch_id)


@pytest.mark.parametrize("damage", [
    {"collection_started_at": None}, {"policy_version": None},
    {"collection_epoch_id": None}, {"collection_epoch_id": "corrupt"},
    {"enabled": "corrupt"},
])
def test_exact_revision_and_scope_can_repair_corrupt_state_by_hiding_only(damage):
    enabled = change().state
    damaged = replace(enabled, **damage)
    assert collection_epoch(damaged, approved_policy_version=POLICY) is None
    assert change(damaged).status == "invalid"
    assert change(damaged, ActivityCommand(False, None)).status == "conflict"
    assert change(damaged, ActivityCommand(False, damaged.revision),
                  authority=ActivityAuthority(PROFILE, "viewer", True)).status == "forbidden"
    hidden = change(damaged, ActivityCommand(False, damaged.revision), policy=None).state
    assert hidden.enabled is False and hidden.revision != damaged.revision
    assert hidden.collection_epoch_id is None and hidden.collection_started_at is None


def test_repair_never_bypasses_missing_or_corrupt_current_revision():
    enabled = change().state
    for damaged in (replace(enabled, revision=None), replace(enabled, revision="broken")):
        result = change(damaged, ActivityCommand(False, damaged.revision), policy=None)
        assert result.status == "invalid" and result.state is None
