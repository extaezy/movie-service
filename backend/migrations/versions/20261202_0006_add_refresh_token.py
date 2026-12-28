import sqlalchemy as sa
from alembic import op

revision = "20261202_0006"
down_revision = "20261202_0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "users", sa.Column("refresh_token_hash", sa.String(64)), schema="movie_service"
    )
    op.add_column(
        "users",
        sa.Column("refresh_token_expires_at", sa.DateTime(timezone=True)),
        schema="movie_service",
    )
    op.create_index(
        "ix_users_refresh_token_hash",
        "users",
        ["refresh_token_hash"],
        unique=True,
        schema="movie_service",
    )
    op.create_check_constraint(
        op.f("ck_users_refresh_token_pair"),
        "users",
        "(refresh_token_hash IS NULL) = (refresh_token_expires_at IS NULL)",
        schema="movie_service",
    )


def downgrade() -> None:
    op.drop_constraint(
        op.f("ck_users_refresh_token_pair"), "users", schema="movie_service"
    )
    op.drop_index(
        "ix_users_refresh_token_hash", table_name="users", schema="movie_service"
    )
    op.drop_column("users", "refresh_token_expires_at", schema="movie_service")
    op.drop_column("users", "refresh_token_hash", schema="movie_service")
