"""Optional opaque revision for future explicit package disclosure CAS."""

import sqlalchemy as sa

from alembic import op

revision = "a57e89fb0ac3"
down_revision = "f46d78ea9fb2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    missing = []
    for table in ("artist_tariffs", "venue_tariffs"):
        columns = {column["name"]: column for column in inspector.get_columns(table)}
        column = columns.get("package_disclosure_revision")
        if column is None:
            missing.append(table)
        elif (
            not isinstance(column["type"], sa.VARCHAR)
            or column["type"].length != 36
            or column["nullable"] is not True
            or column["default"] is not None
        ):
            raise RuntimeError(f"incompatible {table}.package_disclosure_revision")
    for table in missing:
        op.add_column(table, sa.Column("package_disclosure_revision", sa.String(36), nullable=True))


def downgrade() -> None:
    raise RuntimeError("manual migration required to preserve package disclosure revision")
