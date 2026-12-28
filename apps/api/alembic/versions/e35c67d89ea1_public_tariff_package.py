"""Optional public tariff package storage. Existing rows retain NULL."""

import sqlalchemy as sa

from alembic import op

revision = "e35c67d89ea1"
down_revision = "d24b56c78d90"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    missing = []
    for table in ("artist_tariffs", "venue_tariffs"):
        columns = {column["name"]: column for column in inspector.get_columns(table)}
        column = columns.get("public_package_json")
        if column is None:
            missing.append(table)
        elif (
            not isinstance(column["type"], sa.Text)
            or column["nullable"] is not True
            or column["default"] is not None
        ):
            raise RuntimeError(f"incompatible {table}.public_package_json")
    for table in missing:
        op.add_column(table, sa.Column("public_package_json", sa.Text(), nullable=True))


def downgrade() -> None:
    raise RuntimeError("manual migration required to preserve public tariff packages")
