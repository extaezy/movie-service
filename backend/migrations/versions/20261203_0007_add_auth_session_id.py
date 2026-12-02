import sqlalchemy as sa
from alembic import op

revision = "20261203_0007"
down_revision = "20261202_0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "users", sa.Column("auth_session_id", sa.Uuid()), schema="movie_service"
    )
    op.execute(
        "UPDATE movie_service.users "
        "SET refresh_token_hash = NULL, refresh_token_expires_at = NULL"
    )
    op.create_check_constraint(
        op.f("ck_users_auth_session_fields"),
        "users",
        "(auth_session_id IS NULL) = (refresh_token_hash IS NULL)",
        schema="movie_service",
    )


def downgrade() -> None:
    op.drop_constraint(
        op.f("ck_users_auth_session_fields"), "users", schema="movie_service"
    )
    op.execute(
        "UPDATE movie_service.users "
        "SET refresh_token_hash = NULL, refresh_token_expires_at = NULL"
    )
    op.drop_column("users", "auth_session_id", schema="movie_service")
