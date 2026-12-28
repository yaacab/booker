"""Additive nullable public package storage: old tariffs, never live data."""

import os
import sqlite3
from pathlib import Path

import pytest
from alembic.config import Config
from sqlalchemy import VARCHAR, Text, create_engine, inspect, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from alembic import command
from booker_api.db import Base, enable_sqlite_foreign_keys, ensure_sqlite_columns
from booker_api.models import Artist, ArtistTariff, Organization, Venue, VenueTariff
from tests.postgres_harness import isolated_postgres_schema

PREDECESSOR = "d24b56c78d90"
PACKAGE_HEAD = "e35c67d89ea1"
TABLES = ("artist_tariffs", "venue_tariffs")
ARTIST_ORIGINAL = ("legacy-artist-tariff", "legacy-artist", "Сет", 95000, 3)
VENUE_ORIGINAL = ("legacy-venue-tariff", "legacy-venue", "Вечер", 180000)
PACKAGE_TEXT = '{"tariff_unit":"event","version":1}'


def _config(path):
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{path}")
    return config


def _seed_predecessor(engine):
    """Only synthetic rows; use existing profile ORM + pre-migration tariff SQL."""
    with Session(engine) as db:
        db.add_all(
            [
                Organization(id="artist-org", name="Artist", kind="artist"),
                Organization(id="venue-org", name="Venue", kind="venue"),
            ]
        )
        db.flush()
        db.add_all(
            [
                Artist(id="legacy-artist", organization_id="artist-org", name="DJ Test"),
                Venue(id="legacy-venue", organization_id="venue-org", name="Venue Test"),
            ]
        )
        db.flush()
        db.execute(
            text(
                "INSERT INTO artist_tariffs (id,artist_id,title,honorarium_rub,hours) "
                "VALUES ('legacy-artist-tariff','legacy-artist','Сет',95000,3)"
            )
        )
        db.execute(
            text(
                "INSERT INTO venue_tariffs (id,venue_id,title,honorarium_rub) "
                "VALUES ('legacy-venue-tariff','legacy-venue','Вечер',180000)"
            )
        )
        db.commit()


def _assert_columns(engine):
    inspector = inspect(engine)
    for table, parent, parent_key in (
        ("artist_tariffs", "artists", "artist_id"),
        ("venue_tariffs", "venues", "venue_id"),
    ):
        columns = {column["name"]: column for column in inspector.get_columns(table)}
        assert "public_package_json" in columns
        column = columns["public_package_json"]
        assert isinstance(column["type"], Text)
        assert column["nullable"] is True and column["default"] is None
        foreign_keys = inspector.get_foreign_keys(table)
        assert len(foreign_keys) == 1
        assert foreign_keys[0]["constrained_columns"] == [parent_key]
        assert foreign_keys[0]["referred_table"] == parent
        assert foreign_keys[0]["referred_columns"] == ["id"]


def _assert_legacy_rows(engine, package=None):
    with engine.connect() as connection:
        assert connection.execute(
            text(
                "SELECT id,artist_id,title,honorarium_rub,hours,public_package_json FROM artist_tariffs"
            )
        ).one() == (*ARTIST_ORIGINAL, package)
        assert connection.execute(
            text("SELECT id,venue_id,title,honorarium_rub,public_package_json FROM venue_tariffs")
        ).one() == (*VENUE_ORIGINAL, package)
        assert connection.execute(text("SELECT COUNT(*) FROM artists")).scalar_one() == 1
        assert connection.execute(text("SELECT COUNT(*) FROM venues")).scalar_one() == 1
    with Session(engine) as db:
        assert db.get(ArtistTariff, ARTIST_ORIGINAL[0]).public_package_json == package
        assert db.get(VenueTariff, VENUE_ORIGINAL[0]).public_package_json == package


def _assert_fk_enforced(engine):
    for statement in (
        (
            "INSERT INTO artist_tariffs (id,artist_id,title,honorarium_rub,hours) "
            "VALUES ('bad','missing','x',1,1)"
        ),
        (
            "INSERT INTO venue_tariffs (id,venue_id,title,honorarium_rub) "
            "VALUES ('bad','missing','x',1)"
        ),
    ):
        with pytest.raises(IntegrityError), engine.begin() as connection:
            connection.execute(text(statement))


def test_predecessor_copy_upgrade_preserves_rows_and_foreign_keys(tmp_path):
    original, copy = tmp_path / "legacy.db", tmp_path / "copy.db"
    command.upgrade(_config(original), PREDECESSOR)
    source = enable_sqlite_foreign_keys(create_engine(f"sqlite:///{original}"))
    _seed_predecessor(source)
    source.dispose()
    before = original.read_bytes()
    with sqlite3.connect(original) as source_db, sqlite3.connect(copy) as copy_db:
        source_db.backup(copy_db)

    config = _config(copy)
    command.upgrade(config, "head")
    command.upgrade(config, "head")
    engine = enable_sqlite_foreign_keys(create_engine(f"sqlite:///{copy}"))
    _assert_columns(engine)
    _assert_legacy_rows(engine)
    _assert_fk_enforced(engine)
    with engine.connect() as connection:
        assert (
            connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
            == REVISION_HEAD
        )
        assert connection.execute(text("PRAGMA integrity_check")).scalar_one() == "ok"
        assert connection.execute(text("PRAGMA foreign_key_check")).all() == []
    assert original.read_bytes() == before
    engine.dispose()


def test_legacy_sqlite_startup_adopted_idempotently_by_alembic(tmp_path):
    path = tmp_path / "startup.db"
    config = _config(path)
    command.upgrade(config, PREDECESSOR)
    engine = enable_sqlite_foreign_keys(create_engine(f"sqlite:///{path}"))
    _seed_predecessor(engine)
    ensure_sqlite_columns(engine)
    ensure_sqlite_columns(engine)
    _assert_columns(engine)
    _assert_legacy_rows(engine)

    with engine.begin() as connection:
        for table in TABLES:
            connection.execute(
                text(f"UPDATE {table} SET public_package_json=:package"), {"package": PACKAGE_TEXT}
            )
    command.upgrade(config, "head")
    command.upgrade(config, "head")
    ensure_sqlite_columns(engine)
    _assert_columns(engine)
    _assert_legacy_rows(engine, PACKAGE_TEXT)
    with engine.connect() as connection:
        assert (
            connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
            == REVISION_HEAD
        )
    engine.dispose()


def test_fresh_create_all_has_same_nullable_columns_and_no_defaults():
    engine = enable_sqlite_foreign_keys(create_engine("sqlite://"))
    Base.metadata.create_all(engine)
    ensure_sqlite_columns(engine)
    ensure_sqlite_columns(engine)
    _assert_columns(engine)
    _seed_predecessor(engine)
    _assert_legacy_rows(engine)
    _assert_fk_enforced(engine)
    engine.dispose()


@pytest.mark.parametrize("startup", [False, True])
@pytest.mark.parametrize("ddl", ["INTEGER", "TEXT DEFAULT 'legacy'", "TEXT NOT NULL DEFAULT ''"])
def test_incompatible_existing_column_blocks_without_touching_other_table(tmp_path, startup, ddl):
    path = tmp_path / "incompatible.db"
    config = _config(path)
    command.upgrade(config, PREDECESSOR)
    engine = enable_sqlite_foreign_keys(create_engine(f"sqlite:///{path}"))
    _seed_predecessor(engine)
    with engine.begin() as connection:
        connection.execute(text(f"ALTER TABLE artist_tariffs ADD COLUMN public_package_json {ddl}"))
    with pytest.raises(RuntimeError, match="incompatible .*public_package_json"):
        if startup:
            ensure_sqlite_columns(engine)
        else:
            command.upgrade(config, "head")
    assert "public_package_json" not in {
        column["name"] for column in inspect(engine).get_columns("venue_tariffs")
    }
    with engine.connect() as connection:
        assert (
            connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
            == PREDECESSOR
        )
        assert connection.execute(
            text("SELECT id,title,honorarium_rub,hours FROM artist_tariffs")
        ).one() == (
            ARTIST_ORIGINAL[0],
            ARTIST_ORIGINAL[2],
            ARTIST_ORIGINAL[3],
            ARTIST_ORIGINAL[4],
        )
    engine.dispose()


@pytest.mark.postgres_integration
def test_postgres_predecessor_adds_nullable_package_without_data_rewrite():
    dsn = os.environ.get("TEST_POSTGRES_DSN")
    if not dsn:
        pytest.skip("Dedicated PostgreSQL fixture required")
    with isolated_postgres_schema(dsn) as (engine, config, _):
        command.upgrade(config, PREDECESSOR)
        _seed_predecessor(engine)
        command.upgrade(config, "head")
        command.upgrade(config, "head")
        _assert_columns(engine)
        _assert_legacy_rows(engine)
        _assert_fk_enforced(engine)
        with engine.connect() as connection:
            assert (
                connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
                == REVISION_HEAD
            )


DISCLOSURE_HEAD = "f46d78ea9fb2"
DRAFT_TEXT = (
    '{"version": 1, "items": [{"category":"sound","label":"Черновик","fulfilment":"included"}]}'
)
STORAGE_SENTINEL = "a" * 64  # synthetic column-adoption marker, not an actual consent


def _seed_package_predecessor(engine):
    _seed_predecessor(engine)
    with engine.begin() as connection:
        for table in TABLES:
            connection.execute(
                text(f"UPDATE {table} SET public_package_json=:draft"), {"draft": DRAFT_TEXT}
            )


def _assert_disclosure_storage(engine, value=None):
    _assert_columns(engine)
    _assert_legacy_rows(engine, DRAFT_TEXT)
    inspector = inspect(engine)
    for table in TABLES:
        columns = {column["name"]: column for column in inspector.get_columns(table)}
        assert "package_disclosure_sha256" in columns
        column = columns["package_disclosure_sha256"]
        assert isinstance(column["type"], VARCHAR) and column["type"].length == 64
        assert column["nullable"] is True and column["default"] is None
        with engine.connect() as connection:
            assert (
                connection.execute(
                    text(f"SELECT package_disclosure_sha256 FROM {table}")
                ).scalar_one()
                == value
            )
    with Session(engine) as db:
        assert db.get(ArtistTariff, ARTIST_ORIGINAL[0]).package_disclosure_sha256 == value
        assert db.get(VenueTariff, VENUE_ORIGINAL[0]).package_disclosure_sha256 == value


def test_disclosure_copy_upgrade_preserves_existing_drafts_and_price(tmp_path):
    original, copy = tmp_path / "drafts.db", tmp_path / "copy.db"
    command.upgrade(_config(original), PACKAGE_HEAD)
    source = enable_sqlite_foreign_keys(create_engine(f"sqlite:///{original}"))
    _seed_package_predecessor(source)
    source.dispose()
    original_bytes = original.read_bytes()
    with sqlite3.connect(original) as source_db, sqlite3.connect(copy) as target_db:
        source_db.backup(target_db)

    config = _config(copy)
    command.upgrade(config, "head")
    command.upgrade(config, "head")
    engine = enable_sqlite_foreign_keys(create_engine(f"sqlite:///{copy}"))
    _assert_disclosure_storage(engine)
    _assert_fk_enforced(engine)
    with engine.connect() as connection:
        assert (
            connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
            == REVISION_HEAD
        )
        assert connection.execute(text("PRAGMA integrity_check")).scalar_one() == "ok"
        assert connection.execute(text("PRAGMA foreign_key_check")).all() == []
    assert original.read_bytes() == original_bytes
    engine.dispose()


def test_disclosure_sqlite_helper_and_later_alembic_adoption_preserve_data(tmp_path):
    path = tmp_path / "adopt-disclosure.db"
    config = _config(path)
    command.upgrade(config, PACKAGE_HEAD)
    engine = enable_sqlite_foreign_keys(create_engine(f"sqlite:///{path}"))
    _seed_package_predecessor(engine)
    ensure_sqlite_columns(engine)
    ensure_sqlite_columns(engine)
    _assert_disclosure_storage(engine)

    with engine.begin() as connection:
        for table in TABLES:
            connection.execute(
                text(f"UPDATE {table} SET package_disclosure_sha256=:marker"),
                {"marker": STORAGE_SENTINEL},
            )
    command.upgrade(config, "head")
    command.upgrade(config, "head")
    ensure_sqlite_columns(engine)
    _assert_disclosure_storage(engine, STORAGE_SENTINEL)
    with engine.connect() as connection:
        assert (
            connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
            == REVISION_HEAD
        )
    engine.dispose()


def test_disclosure_fresh_model_and_sqlite_helpers_have_no_default():
    engine = enable_sqlite_foreign_keys(create_engine("sqlite://"))
    Base.metadata.create_all(engine)
    ensure_sqlite_columns(engine)
    ensure_sqlite_columns(engine)
    _seed_package_predecessor(engine)
    _assert_disclosure_storage(engine)
    _assert_fk_enforced(engine)
    engine.dispose()


@pytest.mark.parametrize("startup", [False, True])
@pytest.mark.parametrize(
    "ddl",
    [
        "INTEGER",
        "TEXT",
        "VARCHAR(32)",
        "VARCHAR(64) DEFAULT 'legacy'",
        "VARCHAR(64) NOT NULL DEFAULT ''",
    ],
)
def test_disclosure_incompatible_existing_column_blocks_before_first_alter(tmp_path, startup, ddl):
    path = tmp_path / "incompatible-disclosure.db"
    config = _config(path)
    command.upgrade(config, PACKAGE_HEAD)
    engine = enable_sqlite_foreign_keys(create_engine(f"sqlite:///{path}"))
    _seed_package_predecessor(engine)
    # The second table is incompatible, so the first table must not be altered.
    with engine.begin() as connection:
        connection.execute(
            text(f"ALTER TABLE venue_tariffs ADD COLUMN package_disclosure_sha256 {ddl}")
        )
    with pytest.raises(RuntimeError, match="incompatible .*package_disclosure_sha256"):
        if startup:
            ensure_sqlite_columns(engine)
        else:
            command.upgrade(config, "head")
    assert "package_disclosure_sha256" not in {
        c["name"] for c in inspect(engine).get_columns("artist_tariffs")
    }
    with engine.connect() as connection:
        assert (
            connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
            == PACKAGE_HEAD
        )
        for table in TABLES:
            assert (
                connection.execute(text(f"SELECT public_package_json FROM {table}")).scalar_one()
                == DRAFT_TEXT
            )
    engine.dispose()


@pytest.mark.postgres_integration
def test_postgres_disclosure_predecessor_keeps_existing_drafts_opted_out():
    dsn = os.environ.get("TEST_POSTGRES_DSN")
    if not dsn:
        pytest.skip("Dedicated PostgreSQL fixture required")
    with isolated_postgres_schema(dsn) as (engine, config, _):
        command.upgrade(config, PACKAGE_HEAD)
        _seed_package_predecessor(engine)
        command.upgrade(config, "head")
        command.upgrade(config, "head")
        _assert_disclosure_storage(engine)
        _assert_fk_enforced(engine)
        with engine.connect() as connection:
            assert (
                connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
                == REVISION_HEAD
            )


REVISION_HEAD = "b68f91ac2de4"
REVISION_MARKER = "11111111-1111-4111-8111-111111111111"


def _seed_disclosure_predecessor(engine):
    _seed_package_predecessor(engine)
    with engine.begin() as connection:
        for table in TABLES:
            connection.execute(
                text(f"UPDATE {table} SET package_disclosure_sha256=:marker"),
                {"marker": STORAGE_SENTINEL},
            )


def _assert_revision_storage(engine, value=None):
    _assert_disclosure_storage(engine, STORAGE_SENTINEL)
    inspector = inspect(engine)
    for table in TABLES:
        columns = {column["name"]: column for column in inspector.get_columns(table)}
        assert "package_disclosure_revision" in columns
        column = columns["package_disclosure_revision"]
        assert isinstance(column["type"], VARCHAR) and column["type"].length == 36
        assert column["nullable"] is True and column["default"] is None
        with engine.connect() as connection:
            assert (
                connection.execute(
                    text(f"SELECT package_disclosure_revision FROM {table}")
                ).scalar_one()
                == value
            )
    with Session(engine) as db:
        assert db.get(ArtistTariff, ARTIST_ORIGINAL[0]).package_disclosure_revision == value
        assert db.get(VenueTariff, VENUE_ORIGINAL[0]).package_disclosure_revision == value


def test_disclosure_revision_copy_upgrade_preserves_hash_and_draft(tmp_path):
    original, copy = tmp_path / "before-revision.db", tmp_path / "copy.db"
    command.upgrade(_config(original), DISCLOSURE_HEAD)
    source = enable_sqlite_foreign_keys(create_engine(f"sqlite:///{original}"))
    _seed_disclosure_predecessor(source)
    source.dispose()
    previous_bytes = original.read_bytes()
    with sqlite3.connect(original) as source_db, sqlite3.connect(copy) as target_db:
        source_db.backup(target_db)
    config = _config(copy)
    command.upgrade(config, "head")
    command.upgrade(config, "head")
    engine = enable_sqlite_foreign_keys(create_engine(f"sqlite:///{copy}"))
    _assert_revision_storage(engine)
    _assert_fk_enforced(engine)
    with engine.connect() as connection:
        assert (
            connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
            == REVISION_HEAD
        )
        assert connection.execute(text("PRAGMA integrity_check")).scalar_one() == "ok"
        assert connection.execute(text("PRAGMA foreign_key_check")).all() == []
    assert original.read_bytes() == previous_bytes
    engine.dispose()


def test_disclosure_revision_sqlite_startup_and_alembic_adoption(tmp_path):
    path = tmp_path / "revision-adoption.db"
    config = _config(path)
    command.upgrade(config, DISCLOSURE_HEAD)
    engine = enable_sqlite_foreign_keys(create_engine(f"sqlite:///{path}"))
    _seed_disclosure_predecessor(engine)
    ensure_sqlite_columns(engine)
    ensure_sqlite_columns(engine)
    _assert_revision_storage(engine)
    with engine.begin() as connection:
        for table in TABLES:
            connection.execute(
                text(f"UPDATE {table} SET package_disclosure_revision=:marker"),
                {"marker": REVISION_MARKER},
            )
    command.upgrade(config, "head")
    command.upgrade(config, "head")
    ensure_sqlite_columns(engine)
    _assert_revision_storage(engine, REVISION_MARKER)
    engine.dispose()


def test_disclosure_revision_fresh_model_has_no_default():
    engine = enable_sqlite_foreign_keys(create_engine("sqlite://"))
    Base.metadata.create_all(engine)
    ensure_sqlite_columns(engine)
    ensure_sqlite_columns(engine)
    _seed_disclosure_predecessor(engine)
    _assert_revision_storage(engine)
    _assert_fk_enforced(engine)
    engine.dispose()


@pytest.mark.parametrize("startup", [False, True])
@pytest.mark.parametrize(
    "ddl",
    [
        "INTEGER",
        "TEXT",
        "VARCHAR(64)",
        "VARCHAR(36) DEFAULT 'legacy'",
        "VARCHAR(36) NOT NULL DEFAULT ''",
    ],
)
def test_disclosure_revision_incompatible_column_preflights_both_tables(tmp_path, startup, ddl):
    path = tmp_path / "bad-revision.db"
    config = _config(path)
    command.upgrade(config, DISCLOSURE_HEAD)
    engine = enable_sqlite_foreign_keys(create_engine(f"sqlite:///{path}"))
    _seed_disclosure_predecessor(engine)
    with engine.begin() as connection:
        connection.execute(
            text(f"ALTER TABLE venue_tariffs ADD COLUMN package_disclosure_revision {ddl}")
        )
    with pytest.raises(RuntimeError, match="incompatible .*package_disclosure_revision"):
        if startup:
            ensure_sqlite_columns(engine)
        else:
            command.upgrade(config, "head")
    assert "package_disclosure_revision" not in {
        c["name"] for c in inspect(engine).get_columns("artist_tariffs")
    }
    with engine.connect() as connection:
        assert (
            connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
            == DISCLOSURE_HEAD
        )
        for table in TABLES:
            assert connection.execute(
                text(f"SELECT public_package_json,package_disclosure_sha256 FROM {table}")
            ).one() == (DRAFT_TEXT, STORAGE_SENTINEL)
    engine.dispose()


@pytest.mark.postgres_integration
def test_postgres_disclosure_revision_keeps_existing_hash_and_draft():
    dsn = os.environ.get("TEST_POSTGRES_DSN")
    if not dsn:
        pytest.skip("Dedicated PostgreSQL fixture required")
    with isolated_postgres_schema(dsn) as (engine, config, _):
        command.upgrade(config, DISCLOSURE_HEAD)
        _seed_disclosure_predecessor(engine)
        command.upgrade(config, "head")
        command.upgrade(config, "head")
        _assert_revision_storage(engine)
        _assert_fk_enforced(engine)
        with engine.connect() as connection:
            assert (
                connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
                == REVISION_HEAD
            )
