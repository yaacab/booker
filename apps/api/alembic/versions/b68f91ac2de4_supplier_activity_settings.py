"""Private supplier activity settings draft; transfer tombstones, no consent backfill."""

import sqlalchemy as sa

from alembic import op

revision = "b68f91ac2de4"
down_revision = "a57e89fb0ac3"
branch_labels = None
depends_on = None

_TABLES = (("artist", "artists"), ("venue", "venues"))
_SQLITE_UUID4 = (
    "lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || "
    "substr(lower(hex(randomblob(2))),2) || '-a' || substr(lower(hex(randomblob(2))),2) "
    "|| '-' || lower(hex(randomblob(6)))"
)
_VALID = (
    "(enabled = false AND policy_version IS NULL AND collection_started_at IS NULL AND collection_epoch_id IS NULL) "
    "OR (enabled = true AND policy_version IS NOT NULL AND collection_started_at IS NOT NULL "
    "AND collection_epoch_id IS NOT NULL AND revision <> collection_epoch_id)"
)


def upgrade() -> None:
    dialect = op.get_bind().dialect.name
    if dialect not in ("sqlite", "postgresql"):
        raise RuntimeError("unsupported activity settings migration dialect")
    for kind, parent in _TABLES:
        table = f"{kind}_activity_settings"
        op.create_table(
            table,
            sa.Column("profile_id", sa.String(36), sa.ForeignKey(f"{parent}.id"), primary_key=True),
            sa.Column("organization_id", sa.String(36), sa.ForeignKey("organizations.id"), nullable=False),
            sa.Column("enabled", sa.Boolean(), server_default=sa.text("false"), nullable=False),
            sa.Column("revision", sa.String(36), nullable=False),
            sa.Column("policy_version", sa.String(128), nullable=True),
            sa.Column("collection_started_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("collection_epoch_id", sa.String(36), nullable=True),
            sa.CheckConstraint(_VALID, name=f"ck_{table}_consent"),
        )
        trigger = f"{kind}_activity_on_transfer"
        uuid_sql = _SQLITE_UUID4 if dialect == "sqlite" else "gen_random_uuid()::text"
        # Always create a hidden revision tombstone, even on an initial
        # transfer with no settings record. Returning to the original owner
        # must not revive its default (null) or old revision preview.
        tombstone = f"""
            INSERT INTO {table}
                (profile_id, organization_id, enabled, revision, policy_version, collection_started_at, collection_epoch_id)
            VALUES (NEW.id, NEW.organization_id, false, {uuid_sql}, NULL, NULL, NULL)
            ON CONFLICT(profile_id) DO UPDATE SET
                organization_id=excluded.organization_id, enabled=false,
                revision=excluded.revision, policy_version=NULL,
                collection_started_at=NULL, collection_epoch_id=NULL;
        """
        if dialect == "sqlite":
            op.execute(f"""
                CREATE TRIGGER {trigger} AFTER UPDATE OF organization_id ON {parent}
                WHEN NEW.organization_id <> OLD.organization_id
                BEGIN {tombstone} END
            """)
        else:
            op.execute(f"""
                CREATE FUNCTION {trigger}() RETURNS trigger LANGUAGE plpgsql
                SET search_path FROM CURRENT AS $$ BEGIN {tombstone} RETURN NEW; END; $$
            """)
            op.execute(f"""
                CREATE TRIGGER {trigger} AFTER UPDATE OF organization_id ON {parent}
                FOR EACH ROW WHEN (OLD.organization_id IS DISTINCT FROM NEW.organization_id)
                EXECUTE FUNCTION {trigger}()
            """)


def downgrade() -> None:
    bind = op.get_bind()
    dialect = bind.dialect.name
    if dialect not in ("sqlite", "postgresql"):
        raise RuntimeError("unsupported activity settings migration dialect")
    # Never discard consent or revocation tombstones. An empty synthetic
    # expansion can be reversed; populated installations require reviewed
    # retention/export/restore instead, even if every row is disabled.
    if dialect == "postgresql":
        bind.execute(sa.text("LOCK TABLE artist_activity_settings, venue_activity_settings IN ACCESS EXCLUSIVE MODE"))
    else:
        # Start a write transaction without changing any row; nobody may
        # insert a setting in the empty-check/drop interval.
        bind.execute(sa.text("UPDATE artist_activity_settings SET revision=revision WHERE 0"))
    for kind, _ in _TABLES:
        table = f"{kind}_activity_settings"
        if bind.execute(sa.text(f"SELECT COUNT(*) FROM {table}")).scalar_one() != 0:
            raise RuntimeError("nonempty activity settings require manual retention/restore")
    for kind, parent in reversed(_TABLES):
        trigger = f"{kind}_activity_on_transfer"
        if dialect == "sqlite":
            op.execute(f"DROP TRIGGER {trigger}")
        else:
            op.execute(f"DROP TRIGGER {trigger} ON {parent}")
            op.execute(f"DROP FUNCTION {trigger}()")
        op.drop_table(f"{kind}_activity_settings")
