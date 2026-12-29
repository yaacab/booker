"""Optional create-only event request identity. Existing events keep NULLs."""

import sqlalchemy as sa

from alembic import op

revision = "d24b56c78d90"
down_revision = "c13a45b67c89"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    columns = {column["name"] for column in sa.inspect(bind).get_columns("events")}
    for name in ("create_key_hash", "create_fingerprint"):
        if name not in columns:
            op.add_column("events", sa.Column(name, sa.String(64), nullable=True))
    indexes = {index["name"]: index for index in sa.inspect(bind).get_indexes("events")}
    keys = ["organization_id", "create_key_hash"]
    existing = indexes.get("uq_events_org_create_key")
    if existing is None:
        op.create_index("uq_events_org_create_key", "events", keys, unique=True)
    elif not existing["unique"] or existing["column_names"] != keys:
        raise RuntimeError("Unexpected event create index")


def downgrade() -> None:
    raise RuntimeError("manual migration required to preserve event replay identities")
