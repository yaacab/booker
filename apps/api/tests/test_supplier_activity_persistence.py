"""Private consent storage rehearsal on disposable SQLite/guarded PG only."""

import os
from datetime import datetime, timezone
from pathlib import Path

import pytest
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from alembic import command
from booker_api.db import enable_sqlite_foreign_keys
from booker_api.models import Artist, Organization, TeamMember, User, Venue
from booker_api.supplier_activity_persistence import read_activity_settings, write_activity_settings
from booker_api.supplier_activity_settings import (
    ActivityCommand,
    ActivityProfile,
    effective_collection_binding,
)
from tests.postgres_harness import isolated_postgres_schema

PREVIOUS = "a57e89fb0ac3"
REVISION = "b68f91ac2de4"
NOW = datetime(2026, 12, 28, tzinfo=timezone.utc)
POLICY = "synthetic-policy"
VENUE = ActivityProfile("venue", "venue-one", "venue-org")
ARTIST = ActivityProfile("artist", "artist-one", "artist-org")


def config_for(path):
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{path}")
    return config


def seed(engine):
    with Session(engine) as db:
        db.add_all([
            Organization(id="venue-org", name="Venue", kind="venue"),
            Organization(id="venue-other", name="VenueOther", kind="venue"),
            Organization(id="artist-org", name="Artist", kind="artist"),
            Organization(id="artist-other", name="ArtistOther", kind="artist"),
            User(id="owner-v", full_name="Owner Venue"),
            User(id="owner-other", full_name="Other Owner"),
            User(id="viewer-v", full_name="Viewer"),
            User(id="admin-a", full_name="Admin Artist"),
        ])
        db.flush()
        db.add_all([
            TeamMember(user_id="owner-v", organization_id="venue-org", role="owner"),
            TeamMember(user_id="owner-other", organization_id="venue-other", role="owner"),
            TeamMember(user_id="viewer-v", organization_id="venue-org", role="viewer"),
            TeamMember(user_id="admin-a", organization_id="artist-org", role="admin"),
            TeamMember(user_id="owner-other", organization_id="artist-other", role="owner"),
            Venue(id="venue-one", organization_id="venue-org", name="Venue 1"),
            Venue(id="venue-two", organization_id="venue-org", name="Venue 2"),
            Artist(id="artist-one", organization_id="artist-org", name="Artist 1"),
        ])
        db.commit()


@pytest.fixture
def migrated(tmp_path, request):
    if request.node.get_closest_marker("postgres_integration"):
        dsn = os.environ.get("TEST_POSTGRES_DSN")
        if not dsn:
            pytest.skip("Dedicated PostgreSQL fixture required")
        with isolated_postgres_schema(dsn) as (engine, config, _):
            command.upgrade(config, PREVIOUS)
            seed(engine)
            command.upgrade(config, REVISION)
            yield engine, config
        return
    path = tmp_path / "synthetic-activity.db"
    config = config_for(path)
    command.upgrade(config, PREVIOUS)
    engine = enable_sqlite_foreign_keys(create_engine(f"sqlite:///{path}"))
    seed(engine)
    command.upgrade(config, REVISION)
    try:
        yield engine, config
    finally:
        engine.dispose()


def read(engine, actor="owner-v", scope=VENUE):
    return read_activity_settings(engine, actor, scope)


def write(engine, actor="owner-v", scope=VENUE, enabled=True, revision=None, policy=POLICY):
    return write_activity_settings(
        engine, actor, scope, ActivityCommand(enabled, revision, policy),
        approved_policy_version=policy, now=NOW,
    )


def exercise_consent(engine):
    initial = read(engine)
    assert initial.status == "ok" and not initial.state.enabled and initial.state.revision is None
    assert write(engine, actor="viewer-v").status == "forbidden"
    assert write(engine, actor="owner-other").status == "forbidden"
    assert read(engine, actor="owner-other").state is None

    accepted = write(engine).state
    assert accepted.enabled and accepted.revision
    binding = effective_collection_binding(accepted, approved_policy_version=POLICY)
    assert binding.started_at == NOW
    assert read(engine).state == accepted
    assert write(engine, revision=None).status == "conflict"
    assert write(engine, revision="00000000-0000-4000-a000-000000000001").status == "conflict"
    assert read(engine).state == accepted
    assert not read(engine, scope=ActivityProfile("venue", "venue-two", "venue-org")).state.enabled
    assert write(engine, actor="admin-a", scope=ARTIST).status == "applied"

    hidden = write(engine, enabled=False, revision=accepted.revision, policy=None).state
    assert not hidden.enabled and hidden.collection_epoch_id is None and hidden.revision != accepted.revision
    assert write(engine, revision=accepted.revision).status == "conflict"
    reenrolled = write(engine, revision=hidden.revision).state
    assert reenrolled.collection_epoch_id != binding.epoch_id
    with engine.begin() as conn:
        conn.execute(text("DELETE FROM team_members WHERE user_id = 'owner-v'"))
    assert write(engine, revision=reenrolled.revision, enabled=False, policy=None).status == "forbidden"
    assert read(engine).state is None


def exercise_transfer(engine):
    initial = read(engine)
    with engine.begin() as conn:
        conn.execute(text("UPDATE venues SET organization_id='venue-other' WHERE id='venue-one'"))
    assert read(engine).state is None
    other = ActivityProfile("venue", "venue-one", "venue-other")
    snapshot = read(engine, "owner-other", other).state
    assert not snapshot.enabled and snapshot.revision is not None
    accepted = write(engine, "owner-other", other, revision=snapshot.revision).state
    assert accepted.enabled
    with engine.begin() as conn:
        conn.execute(text("UPDATE venues SET organization_id='venue-org' WHERE id='venue-one'"))
    returned = read(engine).state
    assert not returned.enabled and returned.collection_epoch_id is None
    assert returned.revision != accepted.revision
    # Even a pre-transfer default preview must not be replayed after ABA.
    assert write(engine, revision=initial.state.revision).status == "conflict"
    assert write(engine, actor="owner-other", scope=other, revision=accepted.revision).status == "forbidden"
    assert write(engine, revision=returned.revision).status == "applied"


def test_sqlite_private_consent(migrated):
    exercise_consent(migrated[0])


def test_sqlite_transfer_aba(migrated):
    exercise_transfer(migrated[0])


@pytest.mark.postgres_integration
def test_postgres_private_consent(migrated):
    exercise_consent(migrated[0])


@pytest.mark.postgres_integration
def test_postgres_transfer_aba(migrated):
    exercise_transfer(migrated[0])


def test_empty_downgrade_preserves_seed_and_roundtrip(migrated):
    engine, config = migrated
    command.downgrade(config, PREVIOUS)
    assert not inspect(engine).has_table("venue_activity_settings")
    assert not inspect(engine).has_table("artist_activity_settings")
    with engine.connect() as conn:
        assert conn.execute(text("SELECT COUNT(*) FROM venues")).scalar_one() == 2
        assert conn.execute(text("SELECT COUNT(*) FROM artists")).scalar_one() == 1
    command.upgrade(config, REVISION)
    assert read(engine).state.revision is None


def test_nonempty_downgrade_refuses_without_discarding_consent(migrated):
    engine, config = migrated
    state = write(engine).state
    with pytest.raises(RuntimeError, match="nonempty"):
        command.downgrade(config, PREVIOUS)
    assert read(engine).state == state


def test_schema_constraints_and_default_hidden(migrated):
    engine, _ = migrated
    with engine.begin() as conn:
        conn.execute(text(
            "INSERT INTO venue_activity_settings (profile_id,organization_id,revision) "
            "VALUES ('venue-one','venue-org','00000000-0000-4000-a000-000000000001')"
        ))
    assert not read(engine).state.enabled
    for sql in (
        "UPDATE venue_activity_settings SET enabled=true",
        "UPDATE venue_activity_settings SET policy_version='bad'",
        "UPDATE venue_activity_settings SET organization_id='missing'",
    ):
        with pytest.raises(IntegrityError), engine.begin() as conn:
            conn.execute(text(sql))


def exercise_competing_cas(engine):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    state = write(engine).state
    barrier = Barrier(2)

    def toggle(enabled):
        barrier.wait()
        return write(engine, enabled=enabled, revision=state.revision, policy=POLICY if enabled else None)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(toggle, (True, False)))
    assert sorted(result.status for result in results) == ["applied", "conflict"]
    applied = next(result.state for result in results if result.status == "applied")
    assert read(engine).state == applied
    with engine.connect() as conn:
        rows = conn.execute(text(
            "SELECT action,payload FROM audit_logs WHERE entity_type='venue_activity_settings'"
        )).all()
        assert len(rows) == 2  # initial enable + one successful competitor
        assert all("epoch" not in row.payload and "revision" not in row.payload for row in rows)


def test_sqlite_competing_cas(migrated):
    exercise_competing_cas(migrated[0])


@pytest.mark.postgres_integration
def test_postgres_competing_cas(migrated):
    exercise_competing_cas(migrated[0])


def exercise_artist_transfer(engine):
    enabled = write(engine, actor="admin-a", scope=ARTIST).state
    with engine.begin() as conn:
        conn.execute(text("UPDATE artists SET organization_id='artist-other' WHERE id='artist-one'"))
    assert read(engine, "admin-a", ARTIST).state is None
    other = ActivityProfile("artist", "artist-one", "artist-other")
    snapshot = read(engine, "owner-other", other).state
    assert not snapshot.enabled and snapshot.collection_epoch_id is None
    assert snapshot.revision != enabled.revision
    with engine.begin() as conn:
        conn.execute(text("UPDATE artists SET organization_id='artist-org' WHERE id='artist-one'"))
    returned = read(engine, "admin-a", ARTIST).state
    assert not returned.enabled and returned.revision != snapshot.revision
    assert write(engine, "admin-a", ARTIST, revision=enabled.revision).status == "conflict"


def test_sqlite_artist_transfer(migrated):
    exercise_artist_transfer(migrated[0])


@pytest.mark.postgres_integration
def test_postgres_artist_transfer(migrated):
    exercise_artist_transfer(migrated[0])


@pytest.mark.postgres_integration
def test_postgres_empty_and_nonempty_downgrade(migrated):
    engine, config = migrated
    command.downgrade(config, PREVIOUS)
    assert not inspect(engine).has_table("venue_activity_settings")
    command.upgrade(config, REVISION)
    state = write(engine).state
    with pytest.raises(RuntimeError, match="nonempty"):
        command.downgrade(config, PREVIOUS)
    assert read(engine).state == state


def _activity_audit_count(engine):
    with engine.connect() as conn:
        return conn.execute(text(
            "SELECT count(*) FROM audit_logs WHERE entity_type='venue_activity_settings'"
        )).scalar_one()


def _mutation_wins(engine, sql, pg_lock_table, *, revision):
    """Hold an uncommitted mutation before the competing service acquires its lock."""
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    from sqlalchemy import event

    attempted = Event()

    def before_cursor(_conn, _cursor, statement, _params, _context, _executemany):
        normalized = " ".join(statement.upper().split())
        if engine.dialect.name == "sqlite":
            if normalized == "BEGIN IMMEDIATE":
                attempted.set()
        elif "FOR UPDATE" in normalized and f"FROM {pg_lock_table.upper()}" in normalized:
            attempted.set()

    with engine.connect() as conn, ThreadPoolExecutor(max_workers=1) as pool:
        tx = conn.begin()
        conn.execute(text(sql))
        event.listen(engine, "before_cursor_execute", before_cursor)
        try:
            future = pool.submit(write, engine, revision=revision)
            try:
                assert attempted.wait(timeout=5), "competing consent did not reach its lock"
                assert not future.done(), "consent must wait for uncommitted scope/role mutation"
            finally:
                # Release even if a test assertion fails, avoiding a blocked thread.
                tx.commit()
            return future.result(timeout=10)
        finally:
            event.remove(engine, "before_cursor_execute", before_cursor)


def exercise_transfer_wins_consent(engine):
    hidden = write(engine, enabled=False, policy=None).state
    assert _activity_audit_count(engine) == 1
    result = _mutation_wins(
        engine,
        "UPDATE venues SET organization_id='venue-other' WHERE id='venue-one'",
        "venues",
        revision=hidden.revision,
    )
    assert result.status == "forbidden" and result.state is None
    assert read(engine).state is None
    other = ActivityProfile("venue", "venue-one", "venue-other")
    snapshot = read(engine, "owner-other", other).state
    assert snapshot.enabled is False and snapshot.collection_epoch_id is None
    assert snapshot.revision != hidden.revision
    assert _activity_audit_count(engine) == 1  # only previously committed hide


def exercise_role_removal_wins_consent(engine):
    hidden = write(engine, enabled=False, policy=None).state
    assert _activity_audit_count(engine) == 1
    result = _mutation_wins(
        engine,
        "DELETE FROM team_members WHERE user_id='owner-v' AND organization_id='venue-org'",
        "team_members",
        revision=hidden.revision,
    )
    assert result.status == "forbidden" and result.state is None
    assert read(engine).state is None
    # Another legitimately appointed administrator can inspect the unchanged
    # organization-level state, not the revoked member's stale preview.
    with engine.begin() as conn:
        conn.execute(text("UPDATE team_members SET role='admin' WHERE user_id='viewer-v'"))
    assert read(engine, "viewer-v").state == hidden
    assert _activity_audit_count(engine) == 1


def exercise_consent_wins_then_transfer(engine):
    """Opposite order: a valid consent commits first; transfer still clears it."""
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    from sqlalchemy import event

    consent_locked = Event()
    transfer_started = Event()
    release_consent = Event()

    def pause_after_insert(_conn, _cursor, statement, _params, _context, _executemany):
        normalized = " ".join(statement.upper().split())
        if normalized.startswith("INSERT INTO VENUE_ACTIVITY_SETTINGS"):
            consent_locked.set()
            assert release_consent.wait(timeout=10), "test failed to release consent transaction"

    def observe_transfer(_conn, _cursor, statement, _params, _context, _executemany):
        normalized = " ".join(statement.upper().split())
        if normalized.startswith("UPDATE VENUES SET ORGANIZATION_ID"):
            transfer_started.set()

    def transfer():
        with engine.begin() as conn:
            conn.execute(text("UPDATE venues SET organization_id='venue-other' WHERE id='venue-one'"))

    event.listen(engine, "after_cursor_execute", pause_after_insert)
    event.listen(engine, "before_cursor_execute", observe_transfer)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            consent_future = pool.submit(write, engine)
            try:
                assert consent_locked.wait(timeout=5), "consent did not reach private INSERT"
                transfer_future = pool.submit(transfer)
                assert transfer_started.wait(timeout=5), "transfer did not reach UPDATE"
                assert not transfer_future.done(), "transfer must wait for consent parent/write lock"
            finally:
                release_consent.set()
            consent = consent_future.result(timeout=10)
            transfer_future.result(timeout=10)
    finally:
        event.remove(engine, "after_cursor_execute", pause_after_insert)
        event.remove(engine, "before_cursor_execute", observe_transfer)
    assert consent.status == "applied"
    other = ActivityProfile("venue", "venue-one", "venue-other")
    snapshot = read(engine, "owner-other", other).state
    assert snapshot.enabled is False and snapshot.collection_epoch_id is None
    assert snapshot.revision != consent.state.revision
    assert read(engine).state is None
    assert _activity_audit_count(engine) == 1  # authorized committed enable, no stale write


def exercise_restrictive_tombstone_retention(engine):
    hidden = write(engine, enabled=False, policy=None).state
    assert hidden.enabled is False and hidden.revision is not None
    # Transfer creates a new owner's hidden tombstone, not an enabled row.
    with engine.begin() as conn:
        conn.execute(text("UPDATE venues SET organization_id='venue-other' WHERE id='venue-one'"))
    other = ActivityProfile("venue", "venue-one", "venue-other")
    tombstone = read(engine, "owner-other", other).state
    assert not tombstone.enabled
    assert tombstone.revision != hidden.revision
    constraints = inspect(engine).get_foreign_keys("venue_activity_settings")
    assert {fk["referred_table"] for fk in constraints} == {"venues", "organizations"}
    assert all(fk.get("options", {}).get("ondelete") in (None, "NO ACTION", "RESTRICT")
               for fk in constraints)
    for sql in (
        "DELETE FROM venues WHERE id='venue-one'",
        "DELETE FROM organizations WHERE id='venue-other'",
    ):
        with pytest.raises(IntegrityError), engine.begin() as conn:
            conn.execute(text(sql))
    assert read(engine, "owner-other", other).state == tombstone
    assert _activity_audit_count(engine) == 1


@pytest.mark.parametrize("exercise", [
    exercise_transfer_wins_consent,
    exercise_role_removal_wins_consent,
    exercise_consent_wins_then_transfer,
    exercise_restrictive_tombstone_retention,
], ids=["transfer-wins", "role-revoke-wins", "consent-wins-transfer", "retention"])
def test_sqlite_scope_race_and_retention(migrated, exercise):
    exercise(migrated[0])


@pytest.mark.postgres_integration
@pytest.mark.parametrize("exercise", [
    exercise_transfer_wins_consent,
    exercise_role_removal_wins_consent,
    exercise_consent_wins_then_transfer,
    exercise_restrictive_tombstone_retention,
], ids=["transfer-wins", "role-revoke-wins", "consent-wins-transfer", "retention"])
def test_postgres_scope_race_and_retention(migrated, exercise):
    exercise(migrated[0])
