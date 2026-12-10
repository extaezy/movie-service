import pytest
from pydantic import SecretStr

from app.db.models import Base
from app.db.settings import DatabaseSettings, connection_options


def test_postgresql_url_preserves_encoded_password_and_ssl():
    config = DatabaseSettings(
        _env_file=None,
        database_url=SecretStr(
            "postgresql://postgres:p%40ss%2Fword%25@127.0.0.1:5432/postgres?sslmode=require"
        ),
    )
    url, options = connection_options(config)
    assert url.drivername == "postgresql+asyncpg"
    assert url.password == "p@ss/word%"
    assert "sslmode" not in url.query
    assert options["ssl"] == "require"


def test_postgresql_port_6543_is_rejected():
    config = DatabaseSettings(
        _env_file=None,
        database_url=SecretStr(
            "postgresql://postgres:example@127.0.0.1:6543/postgres"
        ),
    )
    with pytest.raises(ValueError, match="port 6543"):
        connection_options(config)


def test_metadata_is_scoped_to_application_schema():
    assert len(Base.metadata.tables) == 13
    assert {table.schema for table in Base.metadata.tables.values()} == {
        "movie_service"
    }
