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
