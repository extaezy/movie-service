import sqlalchemy as sa
from alembic import op

revision = "20261202_0005"
down_revision = "20261127_0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "movies",
        sa.Column(
            "nyt_scanned", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
        schema="movie_service",
    )


def downgrade() -> None:
    op.drop_column("movies", "nyt_scanned", schema="movie_service")
