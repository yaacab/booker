"""Optional public-package disclosure fingerprint storage. No opt-in/backfill."""

import sqlalchemy as sa

from alembic import op

revision = "f46d78ea9fb2"
down_revision = "e35c67d89ea1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    missing = []
    for table in ("artist_tariffs", "venue_tariffs"):
        columns = {column["name"]: column for column in inspector.get_columns(table)}
        column = columns.get("package_disclosure_sha256")
        if column is None:
            missing.append(table)
        elif (
            not isinstance(column["type"], sa.VARCHAR)
            or column["type"].length != 64
            or column["nullable"] is not True
            or column["default"] is not None
        ):
            raise RuntimeError(f"incompatible {table}.package_disclosure_sha256")
    for table in missing:
        op.add_column(table, sa.Column("package_disclosure_sha256", sa.String(64), nullable=True))


def downgrade() -> None:
    raise RuntimeError("manual migration required to preserve package disclosure evidence")
