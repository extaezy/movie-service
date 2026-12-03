import asyncio
import os
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, timedelta
from functools import partial
from hashlib import sha256
from http.cookies import SimpleCookie
from io import BytesIO
from itertools import count
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import HTTPException
from PIL import Image
from pydantic import SecretStr
from sqlalchemy import select, text, update
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError
from sqlalchemy.exc import TimeoutError as SQLAlchemyTimeoutError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.db.models import (
    Base,
    Critic,
    CriticReview,
    CriticSource,
    ExternalSyncState,
    Friendship,
    Genre,
    Movie,
    MovieGenre,
    Profile,
    Rating,
    User,
    UserMovieEntry,
    UserReview,
)
from app.integrations.tmdb import open_tmdb_client

REFRESH_COOKIE = "movie_service_refresh_token"
SESSION_HEADERS = {"X-Requested-With": "XMLHttpRequest"}
TEST_DATABASE_URL = os.getenv("MOVIE_SERVICE_TEST_DATABASE_URL")
pytestmark = [
    pytest.mark.skipif(
        not TEST_DATABASE_URL,
        reason="Set MOVIE_SERVICE_TEST_DATABASE_URL to a disposable local PostgreSQL database",
    ),
    pytest.mark.asyncio(loop_scope="module"),
]


@pytest_asyncio.fixture(scope="module", loop_scope="module")
async def database():
    url = make_url(TEST_DATABASE_URL)
    if url.host not in {"localhost", "127.0.0.1", "::1"}:
        pytest.fail(
            "Integration tests require a disposable LOCAL database, never shared Supabase"
        )
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("DATABASE_URL", TEST_DATABASE_URL)
        patch.setenv("DATABASE_SSL", "disable")
        patch.setenv(
            "JWT_SECRET_KEY",
            "local-integration-tests-secret-key-at-least-32-characters",
        )
        from app.db.database import async_session, engine
        from app.main import app

        yield SimpleNamespace(app=app, sessions=async_session, engine=engine)
        await engine.dispose()


@pytest_asyncio.fixture(autouse=True, loop_scope="module")
async def clean_database(database):
    names = ", ".join(
        f'movie_service."{table.name}"' for table in Base.metadata.sorted_tables
    )
    async with database.engine.begin() as connection:
        await connection.execute(
            text(f"TRUNCATE TABLE {names} RESTART IDENTITY CASCADE")
        )


@pytest_asyncio.fixture(loop_scope="module")
async def client(database):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=database.app), base_url="http://test"
    ) as value:
        yield value


@pytest.fixture
def catalog_tmdb(monkeypatch, tmdb_settings):
    from app.api import movies

    upstream_requests = []

    def use_upstream(handler):
        def record_request(request):
            upstream_requests.append(request)
            return handler(request)

        monkeypatch.setattr(
            movies,
            "open_tmdb_client",
            partial(
                open_tmdb_client,
                config=tmdb_settings,
                transport=httpx.MockTransport(record_request),
            ),
        )

    def unexpected_request(request):
        pytest.fail("This request must read the local catalog without calling TMDB")

    use_upstream(unexpected_request)
    return SimpleNamespace(
        use_upstream=use_upstream,
        upstream_requests=upstream_requests,
        settings=tmdb_settings,
    )


@pytest_asyncio.fixture(loop_scope="module")
async def catalog_sample(database):
    genres = [
        Genre(id=31, tmdb_id=28, name="Боевик"),
        Genre(id=42, tmdb_id=18, name="Драма"),
    ]
    release_dates = {
        11: date(2020, 6, 1),
        12: date(1999, 1, 1),
        13: date(1999, 12, 31),
        14: date(2020, 6, 1),
        15: None,
        16: date(2000, 1, 1),
        17: None,
    }
    genre_ids_by_movie = {
        11: [42, 31],
        12: [31],
        13: [42],
        14: [31],
        15: [31],
        16: [],
        17: [42],
    }
    movies = [
        Movie(
            id=movie_id,
            tmdb_id=1000 + movie_id,
            title=f"Локальный фильм {movie_id}",
            release_date=release_date,
        )
        for movie_id, release_date in release_dates.items()
    ]
    async with database.sessions() as session:
        session.add_all(genres + movies)
        await session.flush()
        session.add_all(
            MovieGenre(movie_id=movie_id, genre_id=genre_id)
            for movie_id, genre_ids in genre_ids_by_movie.items()
            for genre_id in genre_ids
        )
        await session.commit()
    genres_by_id = {genre.id: genre for genre in genres}
    cards = {
        movie.id: {
            "id": movie.id,
            "tmdb_id": movie.tmdb_id,
            "title": movie.title,
            "original_title": None,
            "overview": None,
            "release_date": (
                movie.release_date.isoformat() if movie.release_date else None
            ),
            "poster_path": None,
            "runtime": None,
            "original_language": None,
            "genres": [
                {"id": genre.id, "tmdb_id": genre.tmdb_id, "name": genre.name}
                for genre in sorted(
                    (genres_by_id[genre_id] for genre_id in genre_ids_by_movie[movie.id]),
                    key=lambda genre: genre.tmdb_id,
                )
            ],
        }
        for movie in movies
    }
    return SimpleNamespace(cards=cards)


@pytest_asyncio.fixture(loop_scope="module")
async def catalog_tied_pages(database):
    dated_ids = list(range(1, 23))
    undated_ids = [23, 24]
    async with database.sessions() as session:
        session.add_all(
            Movie(
                id=movie_id,
                tmdb_id=2000 + movie_id,
                title=f"Фильм на границе страниц {movie_id}",
                release_date=date(2020, 6, 1) if movie_id in dated_ids else None,
            )
            for movie_id in reversed(dated_ids + undated_ids)
        )
        await session.commit()
    return SimpleNamespace(dated_ids=dated_ids, undated_ids=undated_ids)


@pytest_asyncio.fixture(loop_scope="module")
async def isolated_movie_database(database, records, monkeypatch):
    from app.db import database as database_module

    application_name = f"movie-service-recovery-{uuid4().hex}"
    recovery_engine = create_async_engine(
        database.engine.url,
        connect_args={
            **database_module.connect_args,
            "server_settings": {"application_name": application_name},
        },
        pool_pre_ping=True,
        pool_size=1,
        max_overflow=0,
        pool_timeout=2,
        hide_parameters=True,
    )
    sessions = async_sessionmaker(recovery_engine, expire_on_commit=False)
    terminated_pids = []

    async def terminate_connection(pid):
        async with database.engine.begin() as connection:
            terminated = await connection.scalar(
                text(
                    "SELECT pg_terminate_backend(pid, 5000) "
                    "FROM pg_stat_activity "
                    "WHERE pid = :pid AND application_name = :application_name "
                    "AND datname = current_database() AND pid <> pg_backend_pid()"
                ),
                {"pid": pid, "application_name": application_name},
            )
        assert terminated is True
        terminated_pids.append(pid)

    try:
        with monkeypatch.context() as patch:
            patch.setattr(database_module, "async_session", sessions)
            yield SimpleNamespace(
                engine=recovery_engine,
                sessions=sessions,
                endpoint=f"/movies/{records[1]}",
                movie_id=records[1],
                terminate_connection=terminate_connection,
                terminated_pids=terminated_pids,
            )
    finally:
        await recovery_engine.dispose()


def registration():
    return {
        "username": "student_1",
        "email": "student@example.com",
        "password": "testing-password-123",
        "password_confirm": "testing-password-123",
    }


async def test_registration_commits_user_and_profile(client, database):
    result = await client.post("/auth/register", json=registration())
    assert result.status_code == 201
    assert set(result.json()) == {"username", "email"}
    async with database.sessions() as session:
        user = await session.scalar(select(User).where(User.username == "student_1"))
        assert user is not None
        assert user.hashed_password.startswith("$argon2id$")
        assert await session.get(Profile, user.id) is not None
    await database.engine.dispose()
    logged_in = await client.post(
        "/auth/login",
        json={"identifier": "student_1", "password": "testing-password-123"},
    )
    assert logged_in.status_code == 200


@pytest.mark.parametrize("username", ["abc", "abcd", "a" * 20, "a" * 21])
async def test_registration_validates_username_length(client, database, username):
    payload = registration()
    payload["username"] = username

    response = await client.post("auth/register", json = payload)

    if len(username) < 4 or len(username) > 20:
        assert response.status_code == 422
        assert any(
            error["loc"] == ["body", "username"]
            for error in response.json()["detail"]
        )

        async with database.sessions() as session:
            assert (await session.scalars(select(User))).all() == []
            assert (await session.scalars(select(Profile))).all() == []
    else:
        assert response.status_code == 201
        assert response.json() == {
            "username": username,
            "email": payload["email"],
        }

        async with database.sessions() as session:
            users = (await session.scalars(select(User))).all()
            profiles = (await session.scalars(select(Profile))).all()

            assert len(users) == 1
            assert len(profiles) == 1

            user = users[0]
            profile = profiles[0]

            assert user.username == username
            assert user.email == payload["email"]
            assert profile.user_id == user.id


@pytest.mark.parametrize(
    ("username", "expected_status"),
    [
        ("abcd", 201),
        ("qa_123", 201),
        ("_abcd", 422),
        ("abcd_", 422),
        ("ab__cd", 422),
        ("ab cd", 422),
        ("тест", 422),
    ],
)
async def test_registration_validates_username_format(
    client, database, username, expected_status
):
    payload = registration()
    endpoint = "/auth/register"
    expected_location = ["body", "username"]

    payload["username"] = username

    response = await client.post(endpoint, json=payload)
    assert response.status_code == expected_status

    async with database.sessions() as session:
        if expected_status == 201:
            assert response.json() == {
                "username": username,
                "email": payload["email"],
            }
            users = (await session.scalars(select(User))).all()
            profiles = (await session.scalars(select(Profile))).all()
            assert len(users) == 1
            assert len(profiles) == 1

            user = users[0]
            profile = profiles[0]

            assert user.username == username
            assert user.email == payload["email"]
            assert profile.user_id == user.id
        else:
            assert any(
                error["loc"] == expected_location
                for error in response.json()["detail"]
            )
            assert (await session.scalars(select(User))).all() == []
            assert (await session.scalars(select(Profile))).all() == []


async def test_registration_treats_usernames_as_case_sensitive(client, database):
    first_payload = registration()
    second_payload = registration()
    first_username = "qa_alpha"
    second_username = "QA_ALPHA"
    second_email = "second@example.com"
    endpoint = "/auth/register"
    expected_status = 201
    expected_users_count = 2
    expected_profiles_count = 2

    first_payload["username"] = first_username
    second_payload["username"] = second_username
    second_payload["email"] = second_email

    first_response = await client.post(endpoint, json=first_payload)
    assert first_response.status_code == expected_status
    second_response = await client.post(endpoint, json=second_payload)
    assert second_response.status_code == expected_status
    async with database.sessions() as session:
        assert first_response.json() == {
            "username": first_username,
            "email": first_payload["email"],
        }
        assert second_response.json() == {
            "username": second_username,
            "email": second_email,
        }
        users = (await session.scalars(select(User))).all()
        profiles = (await session.scalars(select(Profile))).all()
        assert len(users) == expected_users_count
        assert len(profiles) == expected_profiles_count
        first_user = next(user for user in users if user.username == first_username)
        second_user = next(user for user in users if user.username == second_username)
        first_profile = next(
            profile for profile in profiles if profile.user_id == first_user.id
        )
        second_profile = next(
            profile for profile in profiles if profile.user_id == second_user.id
        )
        assert first_user.id != second_user.id
        assert first_user.email == first_payload["email"]
        assert second_user.email == second_payload["email"]
        assert first_profile.user_id == first_user.id
        assert second_profile.user_id == second_user.id


@pytest.mark.parametrize("duplicate_field", ["username", "email"])
async def test_concurrent_registration_rejects_duplicates(
    client, database, duplicate_field
):
    first_payload = registration()
    second_payload = registration()
    second_username = "student_2"
    second_email = "second@example.com"
    endpoint = "/auth/register"
    expected_statuses = [201, 409]
    expected_users_count = 1
    expected_profiles_count = 1

    second_payload["username"] = second_username
    second_payload["email"] = second_email
    second_payload[duplicate_field] = first_payload[duplicate_field]

    first_response, second_response = await asyncio.gather(
        client.post(endpoint, json=first_payload),
        client.post(endpoint, json=second_payload),
    )
    assert sorted([first_response.status_code, second_response.status_code]) == expected_statuses
    async with database.sessions() as session:
        if first_response.status_code == 201:
            successful_payload = first_payload
            successful_response = first_response
        else:
            successful_payload = second_payload
            successful_response = second_response
        assert successful_response.json() == {
            "username": successful_payload["username"],
            "email": successful_payload["email"],
        }
        users = (await session.scalars(select(User))).all()
        profiles = (await session.scalars(select(Profile))).all()
        assert len(users) == expected_users_count
        assert len(profiles) == expected_profiles_count
        user = users[0]
        profile = profiles[0]
        assert user.username == successful_payload["username"]
        assert user.email == successful_payload["email"]
        assert profile.user_id == user.id


async def test_registration_rolls_back_when_profile_creation_fails(
    client, database, monkeypatch
):
    payload = registration()
    endpoint = "/auth/register"
    expected_status = 503
    profile_creation_user_ids = []
    error_message = "Simulated profile creation timeout"

    def fail_profile_creation(*, user_id):
        profile_creation_user_ids.append(user_id)
        raise SQLAlchemyTimeoutError(error_message)

    monkeypatch.setattr(
        "app.repositories.user_repository.Profile",
        fail_profile_creation
    )

    response = await client.post(endpoint, json=payload)
    assert response.status_code == expected_status

    assert len(profile_creation_user_ids) == 1
    assert profile_creation_user_ids[0] is not None

    async with database.sessions() as session:
        assert (await session.scalars(select(User))).all() == []
        assert (await session.scalars(select(Profile))).all() == []


async def test_me_returns_token_owner(client, database):
    first_user_data = registration()
    second_user_data = registration()
    second_user_data["username"] = "student_2"
    second_user_data["email"] = "second@example.com"

    first_registration = await client.post("/auth/register", json=first_user_data)
    assert first_registration.status_code == 201

    second_registration = await client.post("/auth/register", json=second_user_data)
    assert second_registration.status_code == 201

    first_login = await client.post(
        "/auth/login",
        json={
            "identifier": first_user_data["username"],
            "password": first_user_data["password"],
        },
    )
    assert first_login.status_code == 200
    first_token = first_login.json()["access_token"]

    second_login = await client.post(
        "/auth/login",
        json={
            "identifier": second_user_data["username"],
            "password": second_user_data["password"],
        },
    )
    assert second_login.status_code == 200
    second_token = second_login.json()["access_token"]

    first_me = await client.get(
        "/auth/me",
        headers={"Authorization": f"Bearer {first_token}"},
    )
    assert first_me.status_code == 200

    second_me = await client.get(
        "/auth/me",
        headers={"Authorization": f"Bearer {second_token}"},
    )
    assert second_me.status_code == 200

    async with database.sessions() as session:
        first_user = await session.scalar(
            select(User).where(
                User.username == first_user_data["username"]
            )
        )
        second_user = await session.scalar(
            select(User).where(
                User.username == second_user_data["username"]
            )
        )

        assert first_user is not None
        assert second_user is not None

        first_id = first_me.json()["id"]
        second_id = second_me.json()["id"]

        assert first_id != second_id

        assert first_id == str(first_user.id)
        assert second_id == str(second_user.id)

        assert first_me.json() == {
            "id": str(first_user.id),
            "username": first_user_data["username"],
            "email": first_user_data["email"],
            "role": "user",
        }

        assert second_me.json() == {
            "id": str(second_user.id),
            "username": second_user_data["username"],
            "email": second_user_data["email"],
            "role": "user",
        }

@pytest.mark.parametrize("duplicate_field", ["username", "email"])
async def test_duplicate_registration_is_conflict(client, database, duplicate_field):
    original = registration()
    assert (await client.post("/auth/register", json=original)).status_code == 201
    duplicate = {**original, "username": "student_2", "email": "second@example.com"}
    duplicate[duplicate_field] = original[duplicate_field]
    assert (await client.post("/auth/register", json=duplicate)).status_code == 409
    async with database.sessions() as session:
        assert len((await session.scalars(select(User))).all()) == 1
        assert len((await session.scalars(select(Profile))).all()) == 1


@pytest.mark.parametrize("identifier", ["student_1", "student@example.com"])
async def test_login_and_me(client, identifier):
    assert (await client.post("/auth/register", json=registration())).status_code == 201
    logged_in = await client.post(
        "/auth/login",
        json={"identifier": identifier, "password": "testing-password-123"},
    )
    assert logged_in.status_code == 200
    token = logged_in.json()["access_token"]
    result = await client.get("/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert result.status_code == 200
    assert set(result.json()) == {"id", "username", "email", "role"}
    assert result.json()["role"] == "user"
    assert result.json()["username"] == "student_1"


@pytest_asyncio.fixture(loop_scope="module")
async def registered_login(client):
    account = registration()
    response = await client.post("/auth/register", json=account)
    assert response.status_code == 201
    return {"identifier": account["username"], "password": account["password"]}


@pytest.mark.parametrize("scheme", ["http", "https"])
async def test_login_sets_refresh_cookie_and_stores_only_its_hash(
    client, database, registered_login, scheme
):
    login = await client.post(f"{scheme}://test/auth/login", json=registered_login)

    assert login.status_code == 200
    assert login.headers["Cache-Control"] == "no-store"
    cookies = SimpleCookie(login.headers["Set-Cookie"])
    cookie = cookies[REFRESH_COOKIE]
    assert cookie["httponly"]
    assert bool(cookie["secure"]) == (scheme == "https")
    assert cookie["samesite"].lower() == "strict"
    assert cookie["path"] == "/"
    assert cookie["max-age"] == str(7 * 24 * 60 * 60)
    assert len(cookie.value) == 43
    assert cookie.value not in login.text

    async with database.sessions() as session:
        user = await session.scalar(select(User))
        assert user.refresh_token_hash == sha256(cookie.value.encode()).hexdigest()
        assert user.refresh_token_expires_at > datetime.now(UTC)


async def test_refresh_restores_session_without_access_token(
    client, database, registered_login
):
    login = await client.post("/auth/login", json=registered_login)
    assert login.status_code == 200
    assert (await client.get("/auth/me")).status_code == 401
    assert (await client.post("/auth/refresh")).status_code == 403
    async with database.sessions() as session:
        expires_at = await session.scalar(select(User.refresh_token_expires_at))

    refreshed = await client.post("/auth/refresh", headers=SESSION_HEADERS)

    assert refreshed.status_code == 200
    assert refreshed.headers["Cache-Control"] == "no-store"
    assert "Set-Cookie" not in refreshed.headers
    access_token = refreshed.json()["access_token"]
    assert refreshed.json()["token_type"] == "bearer"
    me = await client.get(
        "/auth/me", headers={"Authorization": f"Bearer {access_token}"}
    )
    assert me.status_code == 200
    assert me.json()["username"] == registered_login["identifier"]
    async with database.sessions() as session:
        assert await session.scalar(select(User.refresh_token_expires_at)) == expires_at


async def test_refresh_rejects_expired_cookie(client, database, registered_login):
    login = await client.post("/auth/login", json=registered_login)
    assert login.status_code == 200
    assert client.cookies.get(REFRESH_COOKIE)
    async with database.sessions() as session, session.begin():
        user = await session.scalar(select(User))
        user.refresh_token_expires_at = datetime.now(UTC) - timedelta(seconds=1)

    refreshed = await client.post("/auth/refresh", headers=SESSION_HEADERS)

    assert refreshed.status_code == 401
    assert "access_token" not in refreshed.json()


async def test_logout_clears_cookie_and_revokes_refresh_token(
    client, database, registered_login
):
    login = await client.post("/auth/login", json=registered_login)
    assert login.status_code == 200
    refresh_token = client.cookies[REFRESH_COOKIE]
    assert (await client.post("/auth/logout")).status_code == 403
    assert client.cookies[REFRESH_COOKIE] == refresh_token

    logout = await client.post("/auth/logout", headers=SESSION_HEADERS)

    assert logout.status_code == 204
    assert logout.content == b""
    assert logout.headers["Cache-Control"] == "no-store"
    deleted_cookie = SimpleCookie(logout.headers["Set-Cookie"])[REFRESH_COOKIE]
    assert deleted_cookie["max-age"] == "0"
    assert deleted_cookie["path"] == "/"
    assert REFRESH_COOKIE not in client.cookies
    async with database.sessions() as session:
        user = await session.scalar(select(User))
        assert user.refresh_token_hash is None
        assert user.refresh_token_expires_at is None

    replay = await client.post(
        "/auth/refresh",
        headers={**SESSION_HEADERS, "Cookie": f"{REFRESH_COOKIE}={refresh_token}"},
    )
    assert replay.status_code == 401
    assert (await client.post("/auth/logout", headers=SESSION_HEADERS)).status_code == 204


async def test_second_login_revokes_previous_refresh_cookie(
    client, database, registered_login
):
    first_login = await client.post("/auth/login", json=registered_login)
    assert first_login.status_code == 200
    first_cookie = client.cookies[REFRESH_COOKIE]

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=database.app), base_url="http://test"
    ) as second_client:
        second_login = await second_client.post("/auth/login", json=registered_login)
        assert second_login.status_code == 200
        assert second_client.cookies[REFRESH_COOKIE] != first_cookie

        stale = await client.post("/auth/refresh", headers=SESSION_HEADERS)
        fresh = await second_client.post("/auth/refresh", headers=SESSION_HEADERS)

    assert stale.status_code == 401
    assert "access_token" not in stale.json()
    assert fresh.status_code == 200
    assert fresh.json()["access_token"]


async def test_refresh_rejects_inactive_user(client, database, registered_login):
    login = await client.post("/auth/login", json=registered_login)
    assert login.status_code == 200
    assert client.cookies.get(REFRESH_COOKIE)
    async with database.sessions() as session, session.begin():
        user = await session.scalar(select(User))
        assert user.refresh_token_expires_at > datetime.now(UTC)
        user.is_active = False

    refreshed = await client.post("/auth/refresh", headers=SESSION_HEADERS)

    assert refreshed.status_code == 401
    assert "access_token" not in refreshed.json()


async def test_me_rejects_refresh_token_as_bearer(client, registered_login):
    login = await client.post("/auth/login", json=registered_login)
    assert login.status_code == 200
    refresh_token = client.cookies[REFRESH_COOKIE]

    me = await client.get(
        "/auth/me", headers={"Authorization": f"Bearer {refresh_token}"}
    )

    assert me.status_code == 401
    assert me.headers["WWW-Authenticate"] == "Bearer"
    assert "id" not in me.json()
    refreshed = await client.post("/auth/refresh", headers=SESSION_HEADERS)
    assert refreshed.status_code == 200


async def test_logout_with_old_refresh_cookie_preserves_new_session(
    client, database, registered_login
):
    first_login = await client.post("/auth/login", json=registered_login)
    assert first_login.status_code == 200
    old_cookie = client.cookies[REFRESH_COOKIE]

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=database.app), base_url="http://test"
    ) as second_client:
        second_login = await second_client.post("/auth/login", json=registered_login)
        assert second_login.status_code == 200
        new_cookie = second_client.cookies[REFRESH_COOKIE]
        assert new_cookie != old_cookie

        logout = await client.post("/auth/logout", headers=SESSION_HEADERS)
        assert logout.status_code == 204
        assert REFRESH_COOKIE not in client.cookies
        assert second_client.cookies[REFRESH_COOKIE] == new_cookie
        refreshed = await second_client.post("/auth/refresh", headers=SESSION_HEADERS)

    assert refreshed.status_code == 200
    assert refreshed.json()["access_token"]


async def test_logout_immediately_revokes_existing_access_token(client, registered_login):
    login = await client.post("/auth/login", json=registered_login)
    assert login.status_code == 200
    access_token = login.json()["access_token"]
    headers = {"Authorization": f"Bearer {access_token}"}
    assert (await client.get("/auth/me", headers=headers)).status_code == 200
    logout = await client.post("/auth/logout", headers=SESSION_HEADERS)
    assert logout.status_code == 204
    assert REFRESH_COOKIE not in client.cookies

    me = await client.get("/auth/me", headers=headers)

    assert me.status_code == 401
    assert me.headers["WWW-Authenticate"] == "Bearer"


async def test_inactive_user_and_wrong_credentials_are_rejected(client, database):
    await client.post("/auth/register", json=registration())
    login = {"identifier": "student_1", "password": "testing-password-123"}
    token = (await client.post("/auth/login", json=login)).json()["access_token"]
    missing = await client.post(
        "/auth/login", json={**login, "identifier": "missing_user"}
    )
    wrong = await client.post(
        "/auth/login", json={**login, "password": "wrong-password"}
    )
    assert missing.status_code == wrong.status_code == 401
    assert missing.json() == wrong.json()
    async with database.sessions() as session, session.begin():
        user = await session.scalar(select(User))
        user.is_active = False
    assert (await client.post("/auth/login", json=login)).status_code == 401
    assert (
        await client.get("/auth/me", headers={"Authorization": f"Bearer {token}"})
    ).status_code == 401


async def test_movie_import_commits_movie_genres_and_links(
    client, database, catalog_tmdb, tmdb_details_payload
):
    payload = tmdb_details_payload
    payload["genres"] = [
        {"id": 878, "name": "Фантастика"},
        {"id": 28, "name": "Боевик"},
    ]
    catalog_tmdb.use_upstream(lambda request: httpx.Response(200, json=payload))

    response = await client.get(f"/movies/tmdb/{payload['id']}")

    assert response.status_code == 200
    async with database.sessions() as session:
        movies = (await session.scalars(select(Movie))).all()
        genres = (await session.scalars(select(Genre))).all()
        links = (await session.scalars(select(MovieGenre))).all()
        assert len(movies) == 1
        assert len(genres) == 2
        assert len(links) == 2
        movie = movies[0]
        assert movie.tmdb_id == payload["id"]
        assert movie.release_date == date(1999, 3, 31)
        assert movie.runtime == payload["runtime"]
        assert {(link.movie_id, link.genre_id) for link in links} == {
            (movie.id, genre.id) for genre in genres
        }
        expected_response = {
            "id": movie.id,
            "tmdb_id": payload["id"],
            "title": payload["title"],
            "original_title": payload["original_title"],
            "overview": payload["overview"],
            "release_date": payload["release_date"],
            "poster_path": payload["poster_path"],
            "runtime": payload["runtime"],
            "original_language": payload["original_language"],
            "genres": [
                {"id": genre.id, "tmdb_id": genre.tmdb_id, "name": genre.name}
                for genre in sorted(genres, key=lambda genre: genre.tmdb_id)
            ],
            "average_rating": None,
            "ratings_count": 0,
            "tmdb_vote_average": None,
            "tmdb_vote_count": None,
            "tmdb_rating_updated_at": None,
        }
        assert {(genre.tmdb_id, genre.name) for genre in genres} == {
            (28, "Боевик"), (878, "Фантастика")
        }
    assert response.json() == expected_response
    local_response = await client.get(f"/movies/{movie.id}")
    assert local_response.status_code == 200
    assert local_response.json() == expected_response
    assert len(catalog_tmdb.upstream_requests) == 1


async def test_movie_import_persists_unknown_date_and_runtime(
    client, database, catalog_tmdb, tmdb_details_payload
):
    payload = tmdb_details_payload
    payload.update(release_date="", runtime=0, genres=[])
    catalog_tmdb.use_upstream(lambda request: httpx.Response(200, json=payload))

    response = await client.get(f"/movies/tmdb/{payload['id']}")

    assert response.status_code == 200
    assert response.json()["release_date"] is None
    assert response.json()["runtime"] is None
    assert response.json()["genres"] == []
    async with database.sessions() as session:
        movies = (await session.scalars(select(Movie))).all()
        assert len(movies) == 1
        assert movies[0].id == response.json()["id"]
        assert movies[0].tmdb_id == payload["id"]
        assert movies[0].release_date is None
        assert movies[0].runtime is None
        assert (await session.scalars(select(Genre))).all() == []
        assert (await session.scalars(select(MovieGenre))).all() == []


async def test_movie_import_reuses_existing_genres_and_deduplicates_links(
    client, database, catalog_tmdb, tmdb_details_payload
):
    async with database.sessions() as session, session.begin():
        existing_genre = Genre(tmdb_id=28, name="Сохранённый боевик")
        session.add(existing_genre)
    first_payload = {
        **tmdb_details_payload,
        "genres": [
            {"id": 28, "name": "Новое название"},
            {"id": 878, "name": "Фантастика"},
        ],
    }
    second_payload = {
        **tmdb_details_payload,
        "id": 604,
        "title": "Второй фильм",
        "genres": [
            {"id": 28, "name": "Новое название"},
            {"id": 18, "name": "Драма"},
            {"id": 18, "name": "Драма"},
        ],
    }
    payloads = {603: first_payload, 604: second_payload}
    catalog_tmdb.use_upstream(
        lambda request: httpx.Response(
            200, json=payloads[int(request.url.path.rsplit("/", 1)[-1])]
        )
    )

    first_response = await client.get("/movies/tmdb/603")
    second_response = await client.get("/movies/tmdb/604")

    assert first_response.status_code == second_response.status_code == 200
    assert first_response.json()["id"] != second_response.json()["id"]
    async with database.sessions() as session:
        movies = (await session.scalars(select(Movie))).all()
        genres = (await session.scalars(select(Genre))).all()
        links = (await session.scalars(select(MovieGenre))).all()
        assert len(movies) == 2
        assert len(genres) == 3
        assert len(links) == 4
        genres_by_tmdb_id = {genre.tmdb_id: genre for genre in genres}
        assert genres_by_tmdb_id[28].id == existing_genre.id
        assert genres_by_tmdb_id[28].name == "Сохранённый боевик"
        assert {(link.movie_id, link.genre_id) for link in links} == {
            (first_response.json()["id"], genres_by_tmdb_id[28].id),
            (first_response.json()["id"], genres_by_tmdb_id[878].id),
            (second_response.json()["id"], genres_by_tmdb_id[28].id),
            (second_response.json()["id"], genres_by_tmdb_id[18].id),
        }
        for response, genre_ids in [
            (first_response, [28, 878]),
            (second_response, [18, 28]),
        ]:
            assert response.json()["genres"] == [
                {
                    "id": genres_by_tmdb_id[tmdb_id].id,
                    "tmdb_id": tmdb_id,
                    "name": genres_by_tmdb_id[tmdb_id].name,
                }
                for tmdb_id in genre_ids
            ]
    assert len(catalog_tmdb.upstream_requests) == 2


@pytest.mark.parametrize("token", ["", "local-tmdb-test-token"], ids=["no-token", "configured"])
async def test_cached_movie_is_read_from_database_without_tmdb(
    client, database, catalog_tmdb, tmdb_details_payload, token
):
    payload = tmdb_details_payload
    catalog_tmdb.use_upstream(lambda request: httpx.Response(200, json=payload))
    imported_response = await client.get(f"/movies/tmdb/{payload['id']}")
    assert imported_response.status_code == 200
    original_card = imported_response.json()
    payload["title"] = "Изменённое название TMDB"
    payload["genres"] = [{"id": 18, "name": "Драма"}]
    catalog_tmdb.settings.tmdb_access_token = SecretStr(token)

    def unavailable_upstream(request):
        pytest.fail("Cached cards must not call the unavailable external service")

    catalog_tmdb.use_upstream(unavailable_upstream)

    repeated_response = await client.get(f"/movies/tmdb/{payload['id']}")
    local_response = await client.get(f"/movies/{original_card['id']}")

    assert repeated_response.status_code == local_response.status_code == 200
    assert repeated_response.json() == local_response.json() == original_card
    assert len(catalog_tmdb.upstream_requests) == 1
    async with database.sessions() as session:
        movies = (await session.scalars(select(Movie))).all()
        genres = (await session.scalars(select(Genre))).all()
        links = (await session.scalars(select(MovieGenre))).all()
        assert len(movies) == len(genres) == len(links) == 1
        assert movies[0].id == original_card["id"]
        assert movies[0].title == original_card["title"]
        assert genres[0].tmdb_id == 28
        assert (links[0].movie_id, links[0].genre_id) == (movies[0].id, genres[0].id)


@pytest.mark.parametrize(
    ("failure", "expected_status"),
    [("not-found", 404), ("adult", 404), ("wrong-id", 502), ("timeout", 502)],
)
async def test_failed_movie_import_leaves_catalog_empty(
    client, database, catalog_tmdb, tmdb_details_payload, failure, expected_status
):
    payload = tmdb_details_payload
    if failure == "adult":
        payload["adult"] = True
    elif failure == "wrong-id":
        payload["id"] += 1

    def upstream(request):
        if failure == "timeout":
            raise httpx.ReadTimeout("Simulated TMDB timeout", request=request)
        return httpx.Response(404 if failure == "not-found" else 200, json=payload)

    catalog_tmdb.use_upstream(upstream)

    response = await client.get("/movies/tmdb/603")

    assert response.status_code == expected_status
    assert set(response.json()) == {"detail"}
    assert len(catalog_tmdb.upstream_requests) == 1
    async with database.sessions() as session:
        assert (await session.scalars(select(Movie))).all() == []
        assert (await session.scalars(select(Genre))).all() == []
        assert (await session.scalars(select(MovieGenre))).all() == []


async def test_movie_import_rolls_back_all_catalog_rows_after_database_failure(
    client, database, catalog_tmdb, tmdb_details_payload, monkeypatch
):
    from app.repositories import movie_repository

    payload = tmdb_details_payload
    catalog_tmdb.use_upstream(lambda request: httpx.Response(200, json=payload))
    pending_rows = []

    async def fail_after_inserts(session, movie):
        movies = (await session.scalars(select(Movie))).all()
        genres = (await session.scalars(select(Genre))).all()
        links = (await session.scalars(select(MovieGenre))).all()
        pending_rows.append((len(movies), len(genres), len(links)))
        raise SQLAlchemyTimeoutError("Simulated database failure after catalog inserts")

    with monkeypatch.context() as patch:
        patch.setattr(movie_repository, "movie_response", fail_after_inserts)
        failed_response = await client.get(f"/movies/tmdb/{payload['id']}")

    assert failed_response.status_code == 503
    assert failed_response.json() == {"detail": "База данных временно недоступна"}
    assert pending_rows == [(1, 1, 1)]
    async with database.sessions() as session:
        assert (await session.scalars(select(Movie))).all() == []
        assert (await session.scalars(select(Genre))).all() == []
        assert (await session.scalars(select(MovieGenre))).all() == []

    recovered_response = await client.get(f"/movies/tmdb/{payload['id']}")

    assert recovered_response.status_code == 200
    assert recovered_response.json()["tmdb_id"] == payload["id"]
    async with database.sessions() as session:
        movies = (await session.scalars(select(Movie))).all()
        genres = (await session.scalars(select(Genre))).all()
        links = (await session.scalars(select(MovieGenre))).all()
        assert len(movies) == len(genres) == len(links) == 1
        assert movies[0].id == recovered_response.json()["id"]
        assert (links[0].movie_id, links[0].genre_id) == (movies[0].id, genres[0].id)
    assert len(catalog_tmdb.upstream_requests) == 2


@pytest_asyncio.fixture(loop_scope="module")
async def records(database):
    async with database.sessions() as session:
        async with session.begin():
            user = User(
                username="reviewer",
                email="reviewer@example.com",
                hashed_password="test-only",
            )
            movie = Movie(tmdb_id=12345, title="Test movie")
            session.add_all([user, movie])
        return user.id, movie.id


@pytest_asyncio.fixture(loop_scope="module")
async def rating_headers(database, records):
    user_id, _ = records
    token = await issue_access_for_user(database, user_id)
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.parametrize("score", [1, 10])
async def test_rating_api_accepts_score_boundaries(
    client, database, records, rating_headers, score
):
    user_id, movie_id = records

    response = await client.put(
        f"/movies/{movie_id}/rating", json={"score": score}, headers=rating_headers
    )

    assert response.status_code == 200
    assert response.json() == {"movie_id": movie_id, "score": score}
    async with database.sessions() as session:
        rating = await session.get(Rating, (user_id, movie_id))
        assert rating is not None
        assert rating.score == score


@pytest.mark.parametrize(
    "score",
    [0, 11, 7.5, True],
    ids=["below-minimum", "above-maximum", "fraction", "boolean"],
)
async def test_rating_api_rejects_invalid_scores(
    client, database, records, rating_headers, score
):
    _, movie_id = records

    response = await client.put(
        f"/movies/{movie_id}/rating", json={"score": score}, headers=rating_headers
    )

    assert response.status_code == 422
    async with database.sessions() as session:
        assert (await session.scalars(select(Rating))).all() == []


async def test_rating_api_updates_and_deletes_one_rating(
    client, database, records, rating_headers
):
    user_id, movie_id = records
    endpoint = f"/movies/{movie_id}/rating"

    for score in (8, 6):
        response = await client.put(
            endpoint, json={"score": score}, headers=rating_headers
        )

        assert response.status_code == 200
        assert response.json() == {"movie_id": movie_id, "score": score}
        async with database.sessions() as session:
            ratings = (await session.scalars(select(Rating))).all()
            assert len(ratings) == 1
            assert ratings[0].user_id == user_id
            assert ratings[0].movie_id == movie_id
            assert ratings[0].score == score
        card = await client.get(f"/movies/{movie_id}")
        assert card.status_code == 200
        assert card.json()["average_rating"] == score
        assert card.json()["ratings_count"] == 1

    deleted = await client.delete(endpoint, headers=rating_headers)

    assert deleted.status_code == 204
    assert deleted.content == b""
    async with database.sessions() as session:
        assert (await session.scalars(select(Rating))).all() == []
    card = await client.get(f"/movies/{movie_id}")
    assert card.status_code == 200
    assert card.json()["average_rating"] is None
    assert card.json()["ratings_count"] == 0


@pytest.mark.parametrize(
    "method, payload", [("GET", None), ("PUT", {"score": 9}), ("DELETE", None)]
)
async def test_rating_api_requires_authentication(
    client, database, records, method, payload
):
    user_id, movie_id = records
    async with database.sessions() as session, session.begin():
        session.add(Rating(user_id=user_id, movie_id=movie_id, score=7))

    response = await client.request(
        method, f"/movies/{movie_id}/rating", json=payload
    )

    assert response.status_code == 401
    async with database.sessions() as session:
        rating = await session.get(Rating, (user_id, movie_id))
        assert rating is not None
        assert rating.score == 7


async def test_rating_api_keeps_users_ratings_independent(
    client, database, records, rating_headers
):
    first_user_id, movie_id = records
    async with database.sessions() as session, session.begin():
        second_user = User(
            username="second_rater",
            email="second.rater@example.com",
            hashed_password="test-only",
        )
        session.add(second_user)
    second_token = await issue_access_for_user(database, second_user.id)
    second_headers = {"Authorization": f"Bearer {second_token}"}
    endpoint = f"/movies/{movie_id}/rating"

    first_rating = await client.put(
        endpoint, json={"score": 8}, headers=rating_headers
    )
    second_rating = await client.put(
        endpoint, json={"score": 5}, headers=second_headers
    )

    assert first_rating.status_code == second_rating.status_code == 200
    for headers, score in ((rating_headers, 8), (second_headers, 5)):
        personal_rating = await client.get(endpoint, headers=headers)
        assert personal_rating.status_code == 200
        assert personal_rating.headers["Cache-Control"] == "no-store"
        assert personal_rating.json() == {"movie_id": movie_id, "score": score}
    async with database.sessions() as session:
        ratings = (await session.scalars(select(Rating))).all()
        assert len(ratings) == 2
        assert {rating.user_id: rating.score for rating in ratings} == {
            first_user_id: 8,
            second_user.id: 5,
        }
    card = await client.get(f"/movies/{movie_id}")
    assert card.status_code == 200
    assert card.json()["average_rating"] == 6.5
    assert card.json()["ratings_count"] == 2

    updated = await client.put(
        endpoint, json={"score": 7}, headers=second_headers
    )
    assert updated.status_code == 200
    assert updated.json() == {"movie_id": movie_id, "score": 7}

    deleted = await client.delete(endpoint, headers=second_headers)

    assert deleted.status_code == 204
    no_rating = await client.get(endpoint, headers=second_headers)
    assert no_rating.status_code == 200
    assert no_rating.json() == {"movie_id": movie_id, "score": None}
    missing_movie = await client.get("/movies/2147483647/rating", headers=second_headers)
    assert missing_movie.status_code == 404
    async with database.sessions() as session:
        ratings = (await session.scalars(select(Rating))).all()
        assert len(ratings) == 1
        assert ratings[0].user_id == first_user_id
        assert ratings[0].score == 8
    card = await client.get(f"/movies/{movie_id}")
    assert card.status_code == 200
    assert card.json()["average_rating"] == 8
    assert card.json()["ratings_count"] == 1


@pytest.mark.parametrize("score", [0, 11, None])
async def test_invalid_ratings_are_rejected(database, records, score):
    user_id, movie_id = records
    async with database.sessions() as session:
        with pytest.raises(IntegrityError):
            async with session.begin():
                session.add(Rating(user_id=user_id, movie_id=movie_id, score=score))


async def test_unique_content_and_multiple_lists(database, records):
    user_id, movie_id = records
    async with database.sessions() as session:
        async with session.begin():
            session.add_all(
                [
                    Rating(user_id=user_id, movie_id=movie_id, score=8),
                    UserReview(
                        user_id=user_id, movie_id=movie_id, text="Useful review"
                    ),
                    UserMovieEntry(
                        user_id=user_id, movie_id=movie_id, list_type="watched"
                    ),
                    UserMovieEntry(
                        user_id=user_id, movie_id=movie_id, list_type="favorite"
                    ),
                ]
            )
        for duplicate in [
            Rating(user_id=user_id, movie_id=movie_id, score=9),
            UserReview(user_id=user_id, movie_id=movie_id, text="Second review"),
            UserMovieEntry(user_id=user_id, movie_id=movie_id, list_type="watched"),
        ]:
            with pytest.raises(IntegrityError):
                async with session.begin():
                    session.add(duplicate)


async def test_friendship_cannot_be_self_or_have_unrelated_requester(database, records):
    user_id, _ = records
    async with database.sessions() as session:
        async with session.begin():
            second = User(
                username="second_user",
                email="second@example.com",
                hashed_password="test-only",
            )
            third = User(
                username="third_user",
                email="third@example.com",
                hashed_password="test-only",
            )
            session.add_all([second, third])
        low, high = sorted([user_id, second.id])
        for values in [
            (user_id, user_id, user_id),
            (high, low, low),
            (low, high, third.id),
        ]:
            with pytest.raises(IntegrityError):
                async with session.begin():
                    session.add(
                        Friendship(
                            user_low_id=values[0],
                            user_high_id=values[1],
                            requested_by_id=values[2],
                        )
                    )


async def test_critic_source_consistency_and_unknown_author(database, records):
    _, movie_id = records
    async with database.sessions() as session:
        async with session.begin():
            first = CriticSource(name="Source A")
            second = CriticSource(name="Source B")
            session.add_all([first, second])
            await session.flush()
            critic = Critic(name="Test Critic", source_id=first.id)
            session.add(critic)
        second_id, critic_id = second.id, critic.id
        values = {
            "movie_id": movie_id,
            "excerpt": "Excerpt",
            "external_url": "https://example.com/review",
            "language": "en",
            "verdict": "positive",
        }
        with pytest.raises(IntegrityError):
            async with session.begin():
                session.add(
                    CriticReview(**values, critic_id=critic_id, source_id=second_id)
                )
        async with session.begin():
            session.add(CriticReview(**values, source_id=second_id))


async def test_admin_can_manage_public_and_hidden_critic_reviews(
    client, database, records, rating_headers
):
    user_id, movie_id = records
    admin_endpoint = "/admin/critic-reviews"
    public_endpoint = f"/movies/{movie_id}/critic-reviews"
    assert (await client.get(admin_endpoint)).status_code == 401
    assert (await client.get(admin_endpoint, headers=rating_headers)).status_code == 403

    async with database.sessions() as session, session.begin():
        user = await session.get(User, user_id)
        user.role = "admin"
        source = CriticSource(name="Disabled source", is_active=False)
        session.add(source)
        await session.flush()
        hidden_review = CriticReview(
            movie_id=movie_id,
            source_id=source.id,
            excerpt="Hidden excerpt",
            external_url="https://example.com/hidden",
            language="en",
            moderation_status="pending",
        )
        session.add(hidden_review)

    created = await client.post(
        admin_endpoint,
        headers=rating_headers,
        json={
            "movie_id": movie_id,
            "source_name": "Review source",
            "language": "ru",
            "external_url": "https://example.com/published",
            "excerpt": "Published excerpt",
        },
    )
    assert created.status_code == 201
    review_id = created.json()["id"]

    listed = await client.get(
        admin_endpoint, params={"movie_id": movie_id}, headers=rating_headers
    )
    assert listed.status_code == 200
    assert listed.headers["Cache-Control"] == "no-store"
    assert {review["id"] for review in listed.json()["results"]} == {
        review_id,
        hidden_review.id,
    }
    public = await client.get(public_endpoint)
    assert [review["id"] for review in public.json()["results"]] == [review_id]

    for identifier in (review_id, hidden_review.id):
        deleted = await client.delete(
            f"{admin_endpoint}/{identifier}", headers=rating_headers
        )
        assert deleted.status_code == 204
    assert (await client.get(admin_endpoint, headers=rating_headers)).json()["results"] == []
    assert (await client.get(public_endpoint)).json()["results"] == []


@pytest_asyncio.fixture(loop_scope="module")
async def critic_admin_headers(database):
    async with database.sessions() as session, session.begin():
        admin = User(
            username="critic_admin",
            email="critic_admin@example.com",
            hashed_password="test-only",
            role="admin",
        )
        session.add(admin)
        await session.flush()
    token = await issue_access_for_user(database, admin.id)
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def critic_review_payload(records):
    _, movie_id = records
    return {
        "movie_id": movie_id,
        "source_name": "Review source",
        "critic_name": "First critic",
        "language": "ru",
        "external_url": "https://example.com/published",
        "excerpt": "Published excerpt",
    }


async def test_critic_review_creation_requires_admin(
    client, database, rating_headers, critic_review_payload
):
    response = await client.post(
        "/admin/critic-reviews", headers=rating_headers, json=critic_review_payload
    )

    assert response.status_code == 403
    async with database.sessions() as session:
        assert await session.scalar(select(CriticReview.id)) is None


async def test_critic_review_deletion_requires_admin(
    client, rating_headers, critic_admin_headers, critic_review_payload
):
    created = await client.post(
        "/admin/critic-reviews", headers=critic_admin_headers, json=critic_review_payload
    )
    assert created.status_code == 201
    review_id = created.json()["id"]

    deleted = await client.delete(
        f"/admin/critic-reviews/{review_id}", headers=rating_headers
    )

    assert deleted.status_code == 403
    movie_id = critic_review_payload["movie_id"]
    public = await client.get(f"/movies/{movie_id}/critic-reviews")
    assert public.status_code == 200
    assert [review["id"] for review in public.json()["results"]] == [review_id]


async def test_critic_review_rejects_normalized_duplicate_across_movies(
    client, database, critic_admin_headers, critic_review_payload
):
    async with database.sessions() as session, session.begin():
        second_movie = Movie(tmdb_id=12346, title="Second movie")
        session.add(second_movie)
        await session.flush()
    url = "/admin/critic-reviews"
    first = await client.post(
        url, headers=critic_admin_headers, json=critic_review_payload
    )
    assert first.status_code == 201
    duplicate_payload = {
        **critic_review_payload,
        "movie_id": second_movie.id,
        "source_name": "Another source",
        "critic_name": "Another critic",
        "external_url": "https://EXAMPLE.COM:443/published",
    }

    duplicate = await client.post(
        url, headers=critic_admin_headers, json=duplicate_payload
    )

    assert duplicate.status_code == 409
    async with database.sessions() as session:
        reviews = (await session.scalars(select(CriticReview))).all()
        assert [(review.id, review.movie_id) for review in reviews] == [
            (first.json()["id"], critic_review_payload["movie_id"])
        ]
        assert (await session.scalars(select(CriticSource.name))).all() == [
            "Review source"
        ]
        assert (await session.scalars(select(Critic.name))).all() == ["First critic"]


async def test_critic_review_creation_rejects_unknown_movie(
    client, database, critic_admin_headers, critic_review_payload
):
    response = await client.post(
        "/admin/critic-reviews",
        headers=critic_admin_headers,
        json={**critic_review_payload, "movie_id": 2147483647},
    )

    assert response.status_code == 404
    async with database.sessions() as session:
        assert await session.scalar(select(CriticReview.id)) is None
        assert await session.scalar(select(CriticSource.id)) is None


async def test_public_critic_reviews_filter_language_and_visibility(
    client, database, records
):
    _, movie_id = records
    async with database.sessions() as session, session.begin():
        active = CriticSource(name="Active")
        inactive = CriticSource(name="Inactive", is_active=False)
        session.add_all([active, inactive])
        await session.flush()
        for language, status, source_id, slug in (
            ("ru", "published", active.id, "matching"),
            ("en", "published", active.id, "other-language"),
            ("ru", "pending", active.id, "unpublished"),
            ("ru", "published", inactive.id, "inactive-source"),
        ):
            session.add(
                CriticReview(
                    movie_id=movie_id,
                    source_id=source_id,
                    language=language,
                    moderation_status=status,
                    external_url=f"https://example.com/{slug}",
                    excerpt=slug,
                )
            )

    response = await client.get(
        f"/movies/{movie_id}/critic-reviews", params={"language": "ru"}
    )

    assert response.status_code == 200
    body = response.json()
    assert body["total_results"] == 1
    assert body["total_pages"] == 1
    assert [(result["language"], result["excerpt"]) for result in body["results"]] == [
        ("ru", "matching")
    ]


async def test_critic_review_repeated_deletion_returns_not_found(
    client, critic_admin_headers, critic_review_payload
):
    created = await client.post(
        "/admin/critic-reviews", headers=critic_admin_headers, json=critic_review_payload
    )
    assert created.status_code == 201
    url = f"/admin/critic-reviews/{created.json()['id']}"
    first = await client.delete(url, headers=critic_admin_headers)
    assert first.status_code == 204
    assert first.content == b""

    second = await client.delete(url, headers=critic_admin_headers)

    assert second.status_code == 404


async def test_missing_foreign_key_and_cascade_delete(database, records):
    user_id, movie_id = records
    async with database.sessions() as session:
        with pytest.raises(IntegrityError):
            async with session.begin():
                session.add(Rating(user_id=uuid4(), movie_id=movie_id, score=8))
        async with session.begin():
            session.add(Rating(user_id=user_id, movie_id=movie_id, score=8))
        async with session.begin():
            user = await session.get(User, user_id)
            await session.delete(user)
        assert (await session.scalars(select(Rating))).all() == []


async def test_tables_have_rls_and_root_is_available(client, database):
    async with database.engine.connect() as connection:
        count = await connection.scalar(
            text(
                "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace "
                "WHERE n.nspname='movie_service' AND c.relkind='r' AND c.relrowsecurity"
            )
        )
        assert count == 13
    assert (await client.get("/")).status_code == 200


async def test_concurrent_movie_imports_keep_one_card(
    client, database, catalog_tmdb, tmdb_details_payload
):
    endpoint = "/movies/tmdb/603"
    request_count = 2
    barrier = asyncio.Barrier(request_count)
    timeout_seconds = 5

    payloads = [
        {
            **tmdb_details_payload,
            "title": "Первая версия",
            "genres": [{"id": 28, "name": "Боевик"}],
        },
        {
            **tmdb_details_payload,
            "title": "Вторая версия",
            "genres": [{"id": 18, "name": "Драма"}],
        },
    ]

    expected_status = 200
    expected_movie_count = 1
    expected_genre_count = 1
    expected_link_count = 1
    expected_upstream_request_count = 2

    async def upstream(request):
        payload = payloads[len(catalog_tmdb.upstream_requests) - 1]
        await barrier.wait()
        return httpx.Response(status_code=200, json=payload)

    catalog_tmdb.use_upstream(upstream)
    responses = await asyncio.wait_for(
        asyncio.gather(
            client.get(endpoint),
            client.get(endpoint),
        ),
        timeout=timeout_seconds,
    )
    assert responses[0].status_code == expected_status
    assert responses[1].status_code == expected_status

    first_card = responses[0].json()
    second_card = responses[1].json()
    allowed_versions = []
    for payload in payloads:
        allowed_versions.append(
            (payload["title"], payload["genres"][0]["id"], payload["genres"][0]["name"])
        )
    actual_version = (
        first_card["title"],
        first_card["genres"][0]["tmdb_id"],
        first_card["genres"][0]["name"],
    )
    assert actual_version in allowed_versions
    assert first_card == second_card
    assert first_card["tmdb_id"] == tmdb_details_payload["id"]
    assert len(catalog_tmdb.upstream_requests) == expected_upstream_request_count
    async with database.sessions() as session:
        movies = (await session.scalars(select(Movie))).all()
        genres = (await session.scalars(select(Genre))).all()
        links = (await session.scalars(select(MovieGenre))).all()
        assert len(movies) == expected_movie_count
        assert len(genres) == expected_genre_count
        assert len(links) == expected_link_count
        movie = movies[0]
        genre = genres[0]
        link = links[0]
        assert movie.id == first_card["id"]
        assert movie.tmdb_id == first_card["tmdb_id"]
        assert movie.title == first_card["title"]
        assert first_card["genres"] == [
            {"id": genre.id, "tmdb_id": genre.tmdb_id, "name": genre.name}
        ]
        assert (link.movie_id, link.genre_id) == (movie.id, genre.id)

    def unexpected_request(request):
        pytest.fail("Repeated opening must use the saved card without calling TMDB")

    catalog_tmdb.use_upstream(unexpected_request)
    repeated_response = await client.get(endpoint)
    assert repeated_response.status_code == expected_status
    assert repeated_response.json() == first_card
    assert len(catalog_tmdb.upstream_requests) == expected_upstream_request_count


async def test_concurrent_movie_imports_share_one_genre(
    client, database, catalog_tmdb, tmdb_details_payload
):
    tmdb_ids = (603, 604)
    endpoints = (
        "/movies/tmdb/603",
        "/movies/tmdb/604",
    )

    request_count = 2
    barrier = asyncio.Barrier(request_count)
    timeout_seconds = 5

    shared_genre = {"id": 28, "name": "Боевик"}

    payloads = {
        603: {
            **tmdb_details_payload,
            "id": 603,
            "title": "Первый фильм",
            "genres": [shared_genre.copy()],
        },
        604: {
            **tmdb_details_payload,
            "id": 604,
            "title": "Второй фильм",
            "genres": [shared_genre.copy()],
        },
    }

    expected_status = 200
    expected_movie_count = 2
    expected_genre_count = 1
    expected_link_count = 2
    expected_upstream_request_count = 2

    async def upstream(request):
        payload_id = int(request.url.path.split("/")[-1])
        payload = payloads[payload_id]
        await barrier.wait()
        return httpx.Response(status_code=200, json=payload)

    catalog_tmdb.use_upstream(upstream)
    responses = await asyncio.wait_for(
        asyncio.gather(
            client.get(endpoints[0]),
            client.get(endpoints[1]),
        ),
        timeout=timeout_seconds,
    )
    assert responses[0].status_code == expected_status
    assert responses[1].status_code == expected_status
    first_card = responses[0].json()
    second_card = responses[1].json()
    assert first_card["tmdb_id"] == tmdb_ids[0]
    assert second_card["tmdb_id"] == tmdb_ids[1]
    assert first_card["title"] == payloads[603]["title"]
    assert second_card["title"] == payloads[604]["title"]
    assert first_card["id"] != second_card["id"]
    assert len(first_card["genres"]) == expected_genre_count
    assert len(second_card["genres"]) == expected_genre_count
    assert first_card["genres"][0]["tmdb_id"] == shared_genre["id"]
    assert second_card["genres"][0]["tmdb_id"] == shared_genre["id"]
    assert first_card["genres"][0]["name"] == shared_genre["name"]
    assert second_card["genres"][0]["name"] == shared_genre["name"]
    assert first_card["genres"] == second_card["genres"]
    assert len(catalog_tmdb.upstream_requests) == expected_upstream_request_count
    async with database.sessions() as session:
        result_movies = await session.scalars(select(Movie))
        movies = result_movies.all()
        assert len(movies) == expected_movie_count
        result_genres = await session.scalars(select(Genre))
        genres = result_genres.all()
        assert len(genres) == expected_genre_count
        result_links = await session.scalars(select(MovieGenre))
        links = result_links.all()
        assert len(links) == expected_link_count
        movies_by_tmdb_id = {movie.tmdb_id: movie for movie in movies}
        assert set(movies_by_tmdb_id) == set(tmdb_ids)
        genre = genres[0]
        assert genre.tmdb_id == shared_genre["id"]
        assert genre.name == shared_genre["name"]
        for card in [first_card, second_card]:
            movie = movies_by_tmdb_id[card["tmdb_id"]]
            assert movie.id == card["id"]
            assert movie.title == card["title"]
            assert card["genres"] == [
                {"id": genre.id, "tmdb_id": genre.tmdb_id, "name": genre.name}
            ]
        assert {(link.movie_id, link.genre_id) for link in links} == {
            (movies_by_tmdb_id[tmdb_id].id, genre.id) for tmdb_id in tmdb_ids
        }


@pytest.mark.technical
async def test_local_movie_read_recovers_after_connection_termination(
    client, database, isolated_movie_database, catalog_tmdb, monkeypatch
):
    from app.api import movies

    endpoint = isolated_movie_database.endpoint
    initial_response = await client.get(endpoint)
    assert initial_response.status_code == 200
    expected_card = initial_response.json()
    original_read = movies.get_movie_by_id
    interrupted_pids = []

    async def terminate_before_read(session, movie_id):
        pid = await session.scalar(text("SELECT pg_backend_pid()"))
        interrupted_pids.append(pid)
        await isolated_movie_database.terminate_connection(pid)
        return await original_read(session, movie_id)

    with monkeypatch.context() as patch:
        patch.setattr(movies, "get_movie_by_id", terminate_before_read)
        failed_response = await asyncio.wait_for(client.get(endpoint), timeout=10)

    assert failed_response.status_code == 503
    assert failed_response.json() == {"detail": "База данных временно недоступна"}
    assert len(interrupted_pids) == 1
    assert isolated_movie_database.terminated_pids == interrupted_pids

    recovered_response = await client.get(endpoint)

    assert recovered_response.status_code == 200
    assert recovered_response.json() == expected_card
    async with isolated_movie_database.sessions() as session:
        recovered_pid = await session.scalar(text("SELECT pg_backend_pid()"))
    assert recovered_pid not in interrupted_pids
    async with database.sessions() as session:
        movie = await session.get(Movie, isolated_movie_database.movie_id)
        assert movie is not None
        assert movie.title == expected_card["title"]
    assert catalog_tmdb.upstream_requests == []


@pytest.mark.technical
async def test_local_movie_read_replaces_dead_idle_connection(
    client, isolated_movie_database, catalog_tmdb
):
    endpoint = isolated_movie_database.endpoint
    pid_query = text("SELECT pg_backend_pid()")

    expected_status = 200
    expected_terminated_count = 1

    initial_response = await client.get(endpoint)
    assert initial_response.status_code == expected_status
    expected_card = initial_response.json()

    async with isolated_movie_database.sessions() as session:
        before_pid = await session.scalar(pid_query)

    await isolated_movie_database.terminate_connection(before_pid)
    response = await client.get(endpoint)
    assert response.status_code == expected_status
    assert response.json() == expected_card

    async with isolated_movie_database.sessions() as session:
        after_pid = await session.scalar(pid_query)

    assert after_pid != before_pid
    assert len(isolated_movie_database.terminated_pids) == expected_terminated_count
    assert isolated_movie_database.terminated_pids == [before_pid]
    assert catalog_tmdb.upstream_requests == []


@pytest.mark.parametrize(
    "params, expected_ids",
    [
        pytest.param({}, [11, 14, 16, 13, 12], id="default-sort"),
        pytest.param({"genre_id": 31}, [11, 14, 12], id="internal-genre"),
        pytest.param({"year": 1999}, [13, 12], id="whole-year"),
        pytest.param({"genre_id": 31, "year": 1999}, [12], id="both-filters"),
        pytest.param({"genre_id": 999}, [], id="unknown-genre"),
        pytest.param({"genre_id": 28}, [], id="external-id-is-not-internal"),
        pytest.param({"year": 2010}, [], id="unknown-year"),
        pytest.param({"genre_id": 31, "year": 2000}, [], id="filters-use-and"),
        pytest.param({"year": 1}, [], id="first-supported-year"),
        pytest.param({"year": 9999}, [], id="last-supported-year"),
    ],
)
async def test_catalog_filters_saved_movies_without_tmdb(
    client, catalog_sample, catalog_tmdb, params, expected_ids
):
    response = await client.get("/movies", params=params)

    assert response.status_code == 200
    assert response.json() == {
        "page": 1,
        "page_size": 20,
        "total_results": len(expected_ids),
        "total_pages": 1 if expected_ids else 0,
        "results": [catalog_sample.cards[movie_id] for movie_id in expected_ids],
    }
    assert catalog_tmdb.upstream_requests == []


@pytest.mark.parametrize(
    "sort, expected_ids",
    [
        ("release_date_asc", [12, 13, 16, 11, 14, 15, 17]),
        ("release_date_desc", [11, 14, 16, 13, 12]),
    ],
)
async def test_catalog_sorts_dates_with_id_ties(
    client, catalog_sample, catalog_tmdb, sort, expected_ids
):
    response = await client.get("/movies", params={"sort": sort})

    assert response.status_code == 200
    assert response.json() == {
        "page": 1,
        "page_size": 20,
        "total_results": len(expected_ids),
        "total_pages": 1,
        "results": [catalog_sample.cards[movie_id] for movie_id in expected_ids],
    }
    assert catalog_tmdb.upstream_requests == []


async def test_catalog_descending_dates_include_today_and_exclude_future_and_unknown(
    client, database, catalog_tmdb, monkeypatch
):
    from app.repositories import movie_repository

    today = date(2026, 12, 3)
    monkeypatch.setattr(movie_repository, "catalog_today", lambda: today)
    release_dates = [None, today + timedelta(days=1), today - timedelta(days=1), today]
    async with database.sessions() as session, session.begin():
        session.add_all(
            Movie(
                id=movie_id,
                tmdb_id=movie_id,
                title=f"Movie {movie_id}",
                release_date=release_date,
            )
            for movie_id, release_date in enumerate(release_dates, start=1)
        )

    response = await client.get("/movies")

    assert response.status_code == 200
    assert response.json()["total_results"] == 2
    assert [movie["id"] for movie in response.json()["results"]] == [4, 3]
    assert catalog_tmdb.upstream_requests == []


async def test_catalog_ranks_saved_movies_by_weighted_tmdb_rating(
    client, database, catalog_tmdb
):
    ratings = [(9, 1000), (8, 2000), (8, 2000), (7.5, 10000), (10, 100), (None, None)]
    async with database.sessions() as session, session.begin():
        session.add_all(
            Movie(
                id=movie_id,
                tmdb_id=movie_id,
                title=f"Movie {movie_id}",
                release_date=date(2099, 1, 1) if movie_id == 5 else None,
                tmdb_vote_average=average,
                tmdb_vote_count=votes,
            )
            for movie_id, (average, votes) in reversed(list(enumerate(ratings, start=1)))
        )

    response = await client.get("/movies", params={"sort": "rating_desc"})

    assert response.status_code == 200
    body = response.json()
    assert body["total_results"] == 6
    assert [movie["id"] for movie in body["results"]] == [4, 2, 3, 1, 5, 6]
    assert catalog_tmdb.upstream_requests == []


async def test_catalog_rating_paginates_filtered_movies_with_stable_ties(
    client, database, catalog_tmdb
):
    async with database.sessions() as session, session.begin():
        session.add_all(
            Movie(
                id=movie_id,
                tmdb_id=movie_id,
                title=f"Featured {movie_id}",
                tmdb_vote_average=8,
                tmdb_vote_count=2000,
            )
            for movie_id in range(21, 0, -1)
        )
        session.add(
            Movie(
                id=22,
                tmdb_id=22,
                title="Other",
                tmdb_vote_average=10,
                tmdb_vote_count=10000,
            )
        )

    params = {"sort": "rating_desc", "q": "featured"}
    for page, expected_ids in [(1, list(range(1, 21))), (2, [21]), (3, [])]:
        response = await client.get("/movies", params={**params, "page": page})
        assert response.status_code == 200
        body = response.json()
        assert body["page"] == page
        assert body["total_results"] == 21
        assert body["total_pages"] == 2
        assert [movie["id"] for movie in body["results"]] == expected_ids
    assert catalog_tmdb.upstream_requests == []


@pytest.mark.parametrize("page", [2, 2147483647])
async def test_catalog_out_of_range_page_preserves_filtered_totals(
    client, catalog_sample, catalog_tmdb, page
):
    response = await client.get("/movies", params={"page": page, "genre_id": 31})

    assert response.status_code == 200
    assert response.json() == {
        "page": page,
        "page_size": 20,
        "total_results": 3,
        "total_pages": 1,
        "results": [],
    }
    assert catalog_tmdb.upstream_requests == []


@pytest.mark.parametrize(
    "movie_count, page, expected_size, expected_pages",
    [
        (0, 1, 0, 0),
        (20, 1, 20, 1),
        (20, 2, 0, 1),
        (21, 2, 1, 2),
    ],
)
async def test_catalog_pagination_counts_at_page_boundaries(
    client, database, catalog_tmdb, movie_count, page, expected_size, expected_pages
):
    async with database.sessions() as session:
        session.add_all(
            Movie(
                tmdb_id=3000 + index,
                title=f"Фильм {index}",
                release_date=date(2000, 1, 1),
            )
            for index in range(movie_count)
        )
        await session.commit()

    response = await client.get("/movies", params={"page": page})

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {
        "page", "page_size", "total_results", "total_pages", "results"
    }
    assert body["page"] == page
    assert body["page_size"] == 20
    assert body["total_results"] == movie_count
    assert body["total_pages"] == expected_pages
    assert len(body["results"]) == expected_size
    assert catalog_tmdb.upstream_requests == []


@pytest.mark.parametrize(
    "missing_field, overrides",
    [
        pytest.param("username", {}, id="missing-username"),
        pytest.param("email", {}, id="missing-email"),
        pytest.param("password", {}, id="missing-password"),
        pytest.param("password_confirm", {}, id="missing-password-confirm"),
        pytest.param(None, {"email": "invalid-email"}, id="invalid-email"),
        pytest.param(None, {"email": "name@"}, id="email-without-domain"),
        pytest.param(None, {"email": "@example.com"}, id="email-without-name"),
        *[
            pytest.param(None, {field: None}, id=f"null-{field}")
            for field in ("username", "email", "password", "password_confirm")
        ],
        *[
            pytest.param(
                None, {field: {"value": "nested-private-marker"}}, id=f"object-{field}"
            )
            for field in ("username", "email", "password_confirm")
        ],
        pytest.param(None, {"password": "qa!7"}, id="short-password"),
        pytest.param(
            None, {"password_confirm": "different-private-marker"}, id="mismatch"
        ),
        pytest.param(
            None, {"password": {"value": "nested-private-marker"}}, id="password-object"
        ),
    ],
)
async def test_registration_validation_errors_do_not_expose_input(
    client, database, missing_field, overrides
):
    payload = registration()
    payload.update(overrides)
    if missing_field is not None:
        del payload[missing_field]

    response = await client.post("/auth/register", json=payload)

    assert response.status_code == 422
    errors = response.json()["detail"]
    assert errors
    assert all(set(error) == {"loc", "msg", "type"} for error in errors)
    if missing_field is not None:
        assert any(
            error["loc"] == ["body", missing_field] and error["type"] == "missing"
            for error in errors
        )
    elif "password_confirm" in overrides and isinstance(
        overrides["password_confirm"], str
    ):
        assert any(error["loc"] == ["body"] for error in errors)
    else:
        assert any(
            error["loc"] == ["body", next(iter(overrides))] for error in errors
        )
    for value in payload.values():
        if isinstance(value, str):
            assert value not in response.text
    assert "nested-private-marker" not in response.text
    async with database.sessions() as session:
        assert (await session.scalars(select(User))).all() == []
        assert (await session.scalars(select(Profile))).all() == []


@pytest.mark.parametrize("sort", ["release_date_asc", "release_date_desc"])
async def test_catalog_keeps_stable_order_across_page_boundary(
    client, catalog_tied_pages, catalog_tmdb, sort
):
    endpoint = "/movies"
    first_page_parameters = {"page": 1, "sort": sort}
    second_page_parameters = {"page": 2, "sort": sort}

    expected_status = 200
    expected_page_size = 20
    expected_total_pages = 2
    expected_ids = catalog_tied_pages.dated_ids
    if sort == "release_date_asc":
        expected_ids = expected_ids + catalog_tied_pages.undated_ids
    expected_total_results = len(expected_ids)
    expected_first_page_ids = expected_ids[:expected_page_size]
    expected_second_page_ids = expected_ids[expected_page_size:]
    expected_upstream_requests = []

    first_response = await client.get(endpoint, params=first_page_parameters)
    assert first_response.status_code == expected_status
    first_page_data = first_response.json()
    second_response = await client.get(endpoint, params=second_page_parameters)
    assert second_response.status_code == expected_status
    second_page_data = second_response.json()
    assert first_page_data["page"] == first_page_parameters["page"]
    assert second_page_data["page"] == second_page_parameters["page"]
    for page_data in (first_page_data, second_page_data):
        assert page_data["page_size"] == expected_page_size
        assert page_data["total_results"] == expected_total_results
        assert page_data["total_pages"] == expected_total_pages

    first_page_ids = [
        movie["id"] for movie in first_page_data["results"]
    ]
    second_page_ids = [
        movie["id"] for movie in second_page_data["results"]
    ]

    combined_ids = first_page_ids + second_page_ids

    assert combined_ids == expected_ids
    assert len(set(combined_ids)) == len(combined_ids)
    assert first_page_ids == expected_first_page_ids
    assert second_page_ids == expected_second_page_ids

    second_first_response = await client.get(endpoint, params=first_page_parameters)
    assert second_first_response.status_code == expected_status
    assert second_first_response.json() == first_page_data

    assert expected_upstream_requests == catalog_tmdb.upstream_requests


async def test_adding_same_movie_to_watchlist_does_not_duplicate_it(
    client, records, rating_headers
):
    _, movie_id = records
    username = "reviewer"
    list_type = "watchlist"
    add_endpoint = f"/movies/{movie_id}/lists"
    list_endpoint = f"/users/{username}/movies"
    add_payload = {"list_type": list_type}
    list_params = {"list_type": list_type}

    first_response = await client.post(
        add_endpoint, json=add_payload, headers=rating_headers
    )
    assert first_response.status_code == 201
    second_response = await client.post(
        add_endpoint, json=add_payload, headers=rating_headers
    )
    assert second_response.status_code == 200
    list_response = await client.get(
        list_endpoint, headers=rating_headers, params=list_params
    )
    assert list_response.status_code == 200
    list_data = list_response.json()
    assert list_data["total_results"] == 1
    assert len(list_data["results"]) == 1
    assert list_data["results"][0]["id"] == movie_id


async def test_removing_same_movie_from_watchlist_twice_keeps_it_empty(
    client, records, rating_headers
):
    _, movie_id = records
    username = "reviewer"
    list_type = "watchlist"
    add_endpoint = f"/movies/{movie_id}/lists"
    remove_endpoint = f"{add_endpoint}/{list_type}"
    list_endpoint = f"/users/{username}/movies"
    list_params = {"list_type": list_type}

    added = await client.post(add_endpoint, json=list_params, headers=rating_headers)
    assert added.status_code == 201

    first_delete = await client.delete(remove_endpoint, headers=rating_headers)
    second_delete = await client.delete(remove_endpoint, headers=rating_headers)
    assert first_delete.status_code == 204
    assert second_delete.status_code == 204
    assert first_delete.content == second_delete.content == b""

    response = await client.get(
        list_endpoint, params=list_params, headers=rating_headers
    )
    assert response.status_code == 200
    list_data = response.json()
    assert list_data["total_results"] == 0
    assert list_data["results"] == []


async def test_removing_movie_from_watchlist_preserves_other_lists(
    client, records, rating_headers
):
    _, movie_id = records
    username = "reviewer"
    removed_list = "watchlist"
    retained_lists = ("watched", "favorite")
    add_endpoint = f"/movies/{movie_id}/lists"
    remove_endpoint = f"{add_endpoint}/{removed_list}"
    list_endpoint = f"/users/{username}/movies"

    for list_type in (removed_list, *retained_lists):
        added = await client.post(
            add_endpoint, json={"list_type": list_type}, headers=rating_headers
        )
        assert added.status_code == 201

    removed = await client.delete(remove_endpoint, headers=rating_headers)
    assert removed.status_code == 204

    expected_ids_by_list = {
        "watchlist": [],
        "watched": [movie_id],
        "favorite": [movie_id],
    }
    for list_type, expected_ids in expected_ids_by_list.items():
        response = await client.get(
            list_endpoint, params={"list_type": list_type}, headers=rating_headers
        )
        assert response.status_code == 200
        list_data = response.json()
        assert list_data["total_results"] == len(expected_ids)
        assert [movie["id"] for movie in list_data["results"]] == expected_ids


async def test_removing_movie_from_watchlist_without_token_preserves_entry(
    client, records, rating_headers
):
    _, movie_id = records
    username = "reviewer"
    list_type = "watchlist"
    add_endpoint = f"/movies/{movie_id}/lists"
    remove_endpoint = f"{add_endpoint}/{list_type}"
    list_endpoint = f"/users/{username}/movies"
    add_payload = {"list_type": list_type}
    list_params = {"list_type": list_type}

    add_response = await client.post(
        add_endpoint, json=add_payload, headers=rating_headers
    )
    assert add_response.status_code == 201
    del_response = await client.delete(remove_endpoint)
    assert del_response.status_code == 401
    get_response = await client.get(
        list_endpoint, params=list_params, headers=rating_headers
    )
    assert get_response.status_code == 200
    get_data = get_response.json()
    assert get_data["total_results"] == 1
    assert len(get_data["results"]) == 1
    assert get_data["results"][0]["id"] == movie_id


async def test_second_review_for_same_movie_preserves_first_review(
    client, records, rating_headers
):
    _, movie_id = records
    endpoint = f"/movies/{movie_id}/reviews"
    first_payload = {"text": "Первая рецензия", "contains_spoilers": False}
    second_payload = {"text": "Вторая рецензия", "contains_spoilers": True}

    first_response = await client.post(
        endpoint, json=first_payload, headers=rating_headers
    )
    assert first_response.status_code == 201
    second_response = await client.post(
        endpoint, json=second_payload, headers=rating_headers
    )
    assert second_response.status_code == 409
    get_response = await client.get(endpoint)
    assert get_response.status_code == 200
    get_data = get_response.json()
    assert get_data["total_results"] == 1
    assert len(get_data["results"]) == 1
    assert get_data["results"][0]["text"] == first_payload["text"]
    assert get_data["results"][0]["contains_spoilers"] is False


async def test_updating_review_text_preserves_spoiler_flag(
    client, records, rating_headers
):
    _, movie_id = records
    reviews_endpoint = f"/movies/{movie_id}/reviews"
    create_payload = {"text": "Исходная рецензия", "contains_spoilers": True}
    update_payload = {"text": "Обновлённая рецензия"}

    create_response = await client.post(
        reviews_endpoint, json=create_payload, headers=rating_headers
    )
    assert create_response.status_code == 201
    review_id = create_response.json()["id"]
    patch_url = f"/reviews/{review_id}"
    update_response = await client.patch(
        patch_url, json=update_payload, headers=rating_headers
    )
    assert update_response.status_code == 200
    update_data = update_response.json()
    assert update_data["id"] == review_id
    assert update_data["text"] == update_payload["text"]
    assert update_data["contains_spoilers"] is True
    get_response = await client.get(reviews_endpoint)
    assert get_response.status_code == 200
    get_data = get_response.json()
    assert get_data["total_results"] == 1
    assert get_data["results"][0]["id"] == review_id
    assert get_data["results"][0]["text"] == update_payload["text"]
    assert get_data["results"][0]["contains_spoilers"] is True


async def test_deleting_review_allows_author_to_create_another(
    client, records, rating_headers
):
    _, movie_id = records
    reviews_endpoint = f"/movies/{movie_id}/reviews"
    first_payload = {"text": "Первая рецензия", "contains_spoilers": False}
    second_payload = {"text": "Новая рецензия", "contains_spoilers": True}

    first_response = await client.post(
        reviews_endpoint, json=first_payload, headers=rating_headers
    )
    assert first_response.status_code == 201
    review_id = first_response.json()["id"]
    del_url = f"/reviews/{review_id}"
    del_response = await client.delete(del_url, headers=rating_headers)
    assert del_response.status_code == 204
    assert del_response.content == b""
    get_response = await client.get(reviews_endpoint)
    assert get_response.status_code == 200
    get_data = get_response.json()
    assert get_data["total_results"] == 0
    assert len(get_data["results"]) == 0
    second_response = await client.post(
        reviews_endpoint, json=second_payload, headers=rating_headers
    )
    assert second_response.status_code == 201
    second_data = second_response.json()
    assert second_data["text"] == second_payload["text"]
    assert second_data["contains_spoilers"] is True


async def test_another_user_cannot_update_or_delete_review(
    client, database, records, rating_headers
):
    _, movie_id = records
    reviews_endpoint = f"/movies/{movie_id}/reviews"
    create_payload = {"text": "Рецензия автора", "contains_spoilers": False}
    update_payload = {"text": "Чужое изменение", "contains_spoilers": True}

    first_response = await client.post(
        reviews_endpoint, json=create_payload, headers=rating_headers
    )
    assert first_response.status_code == 201
    review_id = first_response.json()["id"]
    review_url = f"/reviews/{review_id}"

    async with database.sessions() as session, session.begin():
        second_user = User(
            username="second_reviewer",
            email="second.reviewer@example.com",
            hashed_password="test-only",
        )
        session.add(second_user)

    second_token = await issue_access_for_user(database, second_user.id)
    second_headers = {"Authorization": f"Bearer {second_token}"}

    patch_response = await client.patch(
        review_url, json=update_payload, headers=second_headers
    )
    assert patch_response.status_code == 404
    del_response = await client.delete(review_url, headers=second_headers)
    assert del_response.status_code == 404
    get_response = await client.get(reviews_endpoint)
    assert get_response.status_code == 200
    get_data = get_response.json()
    assert get_data["total_results"] == 1
    assert get_data["results"][0]["id"] == review_id
    assert get_data["results"][0]["text"] == create_payload["text"]
    assert get_data["results"][0]["contains_spoilers"] is False


async def test_guest_can_read_review_from_private_profile(
    client, database, records, rating_headers
):
    user_id, movie_id = records
    reviews_endpoint = f"/movies/{movie_id}/reviews"
    create_payload = {"text": "Рецензия закрытого профиля", "contains_spoilers": False}

    async with database.sessions() as session, session.begin():
        profile = Profile(user_id=user_id, is_private=True)
        session.add(profile)

    create_response = await client.post(
        reviews_endpoint, json=create_payload, headers=rating_headers
    )
    assert create_response.status_code == 201
    review_id = create_response.json()["id"]
    get_response = await client.get(reviews_endpoint)
    assert get_response.status_code == 200
    get_data = get_response.json()
    assert get_data["total_results"] == 1
    assert get_data["results"][0]["id"] == review_id
    assert get_data["results"][0]["text"] == create_payload["text"]
    assert get_data["results"][0]["contains_spoilers"] is False


async def test_private_watchlist_is_visible_to_owner_but_hidden_from_guest(
    client, database, records, rating_headers
):
    user_id, movie_id = records
    username = "reviewer"
    missing_username = "missing_reviewer"
    list_type = "watchlist"
    add_endpoint = f"/movies/{movie_id}/lists"
    owner_list_endpoint = f"/users/{username}/movies"
    missing_list_endpoint = f"/users/{missing_username}/movies"
    list_params = {"list_type": list_type}

    async with database.sessions() as session, session.begin():
        profile = Profile(user_id=user_id, is_private=True)
        session.add(profile)

    add_response = await client.post(
        add_endpoint, json=list_params, headers=rating_headers
    )
    assert add_response.status_code == 201
    get_response = await client.get(
        owner_list_endpoint, params=list_params, headers=rating_headers
    )
    assert get_response.status_code == 200
    get_data = get_response.json()
    assert get_data["total_results"] == 1
    assert get_data["results"][0]["id"] == movie_id
    no_token_get_response = await client.get(owner_list_endpoint, params=list_params)
    assert no_token_get_response.status_code == 404
    no_token_get_data = no_token_get_response.json()
    no_user_get_response = await client.get(missing_list_endpoint, params=list_params)
    assert no_user_get_response.status_code == 404
    assert no_user_get_response.json() == no_token_get_data


async def test_friend_can_read_private_watchlist_after_acceptance(
    client, database, records, rating_headers
):
    owner_id, movie_id = records
    owner_username = "reviewer"
    friend_username = "watchlist_friend"
    list_type = "watchlist"
    add_endpoint = f"/movies/{movie_id}/lists"
    list_endpoint = f"/users/{owner_username}/movies"
    list_params = {"list_type": list_type}

    async with database.sessions() as session, session.begin():
        profile = Profile(user_id=owner_id, is_private=True)
        session.add(profile)
        friend = User(
            username=friend_username,
            email="watchlist.friend@example.com",
            hashed_password="test-only",
        )
        session.add(friend)

    second_token = await issue_access_for_user(database, friend.id)
    second_headers = {"Authorization": f"Bearer {second_token}"}

    add_response = await client.post(
        add_endpoint, json=list_params, headers=rating_headers
    )
    assert add_response.status_code == 201

    preview = await client.get(f"/users/{owner_username}", headers=second_headers)
    assert preview.json() == {"username": owner_username, "avatar_url": None}

    status_endpoint = f"/friends/status/{owner_username}"
    visitor_status = await client.get(status_endpoint)
    assert visitor_status.status_code == 401
    before_request = await client.get(status_endpoint, headers=second_headers)
    assert before_request.json() == {"status": "none"}

    request_endpoint = f"/friends/requests/by-username/{owner_username}"
    request_response = await client.post(request_endpoint, headers=second_headers)
    assert request_response.status_code == 201
    assert request_response.content == b""
    duplicate_response = await client.post(request_endpoint, headers=second_headers)
    assert duplicate_response.status_code == 409
    outgoing_status = await client.get(status_endpoint, headers=second_headers)
    assert outgoing_status.json() == {"status": "outgoing"}
    assert outgoing_status.headers["Cache-Control"] == "no-store"
    incoming_status = await client.get(
        f"/friends/status/{friend_username}", headers=rating_headers
    )
    assert incoming_status.json() == {"status": "incoming"}

    pending_response = await client.get(
        list_endpoint, params=list_params, headers=second_headers
    )
    assert pending_response.status_code == 404

    incoming = await client.get("/friends/requests", headers=rating_headers)
    assert incoming.status_code == 200
    [friend_request] = incoming.json()["results"]
    assert friend_request["sender"]["id"] == str(friend.id)
    acceptance = await client.post(
        f"/friends/requests/{friend_request['id']}/accept", headers=rating_headers
    )
    assert acceptance.status_code == 200
    accepted_status = await client.get(status_endpoint, headers=second_headers)
    assert accepted_status.json() == {"status": "accepted"}

    accepted_response = await client.get(
        list_endpoint, params=list_params, headers=second_headers
    )
    assert accepted_response.status_code == 200
    accepted_data = accepted_response.json()
    assert accepted_data["total_results"] == 1
    assert len(accepted_data["results"]) == 1
    assert accepted_data["results"][0]["id"] == movie_id

    removed = await client.delete(f"/friends/{owner_id}", headers=second_headers)
    assert removed.status_code == 204
    removed_status = await client.get(status_endpoint, headers=second_headers)
    assert removed_status.json() == {"status": "none"}
    revoked = await client.get(list_endpoint, params=list_params, headers=second_headers)
    assert revoked.status_code == 404


async def issue_access_for_user(database, user_id):
    from app.core.tokens import (
        create_access_token,
        create_refresh_token,
        hash_refresh_token,
    )

    session_id = uuid4()
    async with database.sessions() as session:
        await session.execute(
            update(User).where(User.id == user_id).values(
                auth_session_id=session_id,
                refresh_token_hash=hash_refresh_token(create_refresh_token()),
                refresh_token_expires_at=datetime.now(UTC) + timedelta(days=7),
            )
        )
        await session.commit()
    return create_access_token(str(user_id), str(session_id))


@pytest_asyncio.fixture(loop_scope="module")
async def filtered_movie_lists(database, records):
    user_id, _ = records
    async with database.sessions() as session, session.begin():
        drama = Genre(tmdb_id=18, name="Drama")
        comedy = Genre(tmdb_id=35, name="Comedy")
        matches = [
            Movie(tmdb_id=3000 + number, title=f"Orbit {number}")
            for number in range(1, 22)
        ]
        wrong_title = Movie(tmdb_id=3101, title="Comet")
        wrong_genre = Movie(tmdb_id=3102, title="Orbit Comedy")
        movies = [*matches, wrong_title, wrong_genre]
        session.add_all([drama, comedy, *movies])
        await session.flush()
        session.add_all(
            MovieGenre(
                movie_id=movie.id,
                genre_id=comedy.id if movie is wrong_genre else drama.id,
            )
            for movie in movies
        )
        session.add_all(
            UserMovieEntry(user_id=user_id, movie_id=movie.id, list_type=list_type)
            for movie in movies
            for list_type in ("watched", "watchlist")
        )
    return SimpleNamespace(
        genre_id=drama.id,
        matching_ids=sorted((movie.id for movie in matches), reverse=True),
        extra_match_id=wrong_genre.id,
    )


@pytest.mark.parametrize("list_type", ["watched", "watchlist"])
async def test_personal_list_search_is_case_insensitive(
    client, rating_headers, filtered_movie_lists, list_type
):
    response = await client.get(
        "/users/reviewer/movies",
        headers=rating_headers,
        params={"list_type": list_type, "q": "  bIt CoMe  "},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["total_results"] == 1
    assert [movie["id"] for movie in body["results"]] == [
        filtered_movie_lists.extra_match_id
    ]


async def test_personal_list_combines_search_and_genre_before_pagination(
    client, rating_headers, filtered_movie_lists
):
    query = {
        "list_type": "watched",
        "q": "orbit",
        "genre_id": filtered_movie_lists.genre_id,
    }
    expected_ids = filtered_movie_lists.matching_ids
    for page, page_ids in [(1, expected_ids[:20]), (2, expected_ids[20:]), (3, [])]:
        response = await client.get(
            "/users/reviewer/movies",
            headers=rating_headers,
            params={**query, "page": page},
        )
        assert response.status_code == 200
        body = response.json()
        assert body["page"] == page
        assert body["total_results"] == 21
        assert body["total_pages"] == 2
        assert [movie["id"] for movie in body["results"]] == page_ids


async def test_favorites_reject_search_and_genre_filters(client, rating_headers):
    for filters in ({"q": "orbit"}, {"genre_id": 1}):
        response = await client.get(
            "/users/reviewer/movies",
            headers=rating_headers,
            params={"list_type": "favorite", **filters},
        )
        assert response.status_code == 422


async def test_catalog_genres_only_include_linked_genres_once_in_order(
    client, database, catalog_tmdb
):
    async with database.sessions() as session, session.begin():
        session.add_all(
            [
                Movie(id=1, tmdb_id=401, title="First movie"),
                Movie(id=2, tmdb_id=402, title="Second movie"),
                Genre(id=1, tmdb_id=18, name="Drama"),
                Genre(id=2, tmdb_id=35, name="Comedy"),
                Genre(id=3, tmdb_id=36, name="Comedy"),
                Genre(id=4, tmdb_id=99, name="Unused"),
            ]
        )
        await session.flush()
        session.add_all(
            MovieGenre(movie_id=movie_id, genre_id=genre_id)
            for movie_id, genre_id in [(1, 1), (2, 1), (1, 3), (2, 2)]
        )

    response = await client.get("/movies/genres")

    assert response.status_code == 200
    assert response.json() == [
        {"id": 2, "tmdb_id": 35, "name": "Comedy"},
        {"id": 3, "tmdb_id": 36, "name": "Comedy"},
        {"id": 1, "tmdb_id": 18, "name": "Drama"},
    ]
    assert catalog_tmdb.upstream_requests == []


@pytest_asyncio.fixture(loop_scope="module")
async def avatar_profile(database, records, rating_headers, monkeypatch, tmp_path):
    from app.api import users
    from app.services import avatar_service

    monkeypatch.setattr(users, "AVATAR_DIRECTORY", tmp_path)
    monkeypatch.setattr(avatar_service, "AVATAR_DIRECTORY", tmp_path)
    user_id, _ = records
    async with database.sessions() as session, session.begin():
        session.add(Profile(user_id=user_id))
    return SimpleNamespace(
        user_id=user_id,
        headers=rating_headers,
        directory=tmp_path,
        upload=avatar_image_upload("PNG"),
    )


def avatar_image_upload(image_format):
    extension = image_format.lower()
    with Image.new("RGB", (800, 400), "blue") as image, BytesIO() as data:
        image.save(data, format=image_format)
        return {"file": (f"avatar.{extension}", data.getvalue(), f"image/{extension}")}


@pytest.mark.parametrize("image_format", ["PNG", "JPEG", "WEBP"])
async def test_avatar_upload_stores_public_jpeg_and_updates_profile(
    client, database, avatar_profile, image_format
):
    response = await client.post(
        "/users/me/avatar",
        headers=avatar_profile.headers,
        files=avatar_image_upload(image_format),
    )

    assert response.status_code == 200
    avatar_url = response.json()["avatar_url"]
    assert avatar_url.startswith("/users/avatars/")
    async with database.sessions() as session:
        profile = await session.get(Profile, avatar_profile.user_id)
        assert profile.avatar_url == avatar_url
    public = await client.get(avatar_url)
    assert public.status_code == 200
    assert public.headers["Content-Type"] == "image/jpeg"
    assert public.headers["X-Content-Type-Options"] == "nosniff"
    with Image.open(BytesIO(public.content)) as image:
        assert image.format == "JPEG"
        assert image.size == (512, 256)


async def test_avatar_replacement_removes_previous_local_file(client, avatar_profile):
    first = await client.post(
        "/users/me/avatar", headers=avatar_profile.headers, files=avatar_profile.upload
    )
    assert first.status_code == 200
    first_url = first.json()["avatar_url"]

    second = await client.post(
        "/users/me/avatar", headers=avatar_profile.headers, files=avatar_profile.upload
    )

    assert second.status_code == 200
    second_url = second.json()["avatar_url"]
    assert second_url != first_url
    assert (await client.get(first_url)).status_code == 404
    assert (await client.get(second_url)).status_code == 200
    assert [file.stem for file in avatar_profile.directory.iterdir()] == [
        second_url.rsplit("/", 1)[1]
    ]


async def test_avatar_database_failure_preserves_previous_file(
    client, database, avatar_profile, monkeypatch
):
    first = await client.post(
        "/users/me/avatar", headers=avatar_profile.headers, files=avatar_profile.upload
    )
    assert first.status_code == 200
    avatar_url = first.json()["avatar_url"]
    files_before = set(avatar_profile.directory.iterdir())
    assert len(files_before) == 1
    failing_commit = AsyncMock(side_effect=SQLAlchemyTimeoutError("db unavailable"))
    with monkeypatch.context() as patch:
        patch.setattr(AsyncSession, "commit", failing_commit)
        failed = await client.post(
            "/users/me/avatar",
            headers=avatar_profile.headers,
            files=avatar_profile.upload,
        )

    assert failed.status_code == 503
    failing_commit.assert_awaited_once()
    assert set(avatar_profile.directory.iterdir()) == files_before
    assert (await client.get(avatar_url)).status_code == 200
    async with database.sessions() as session:
        profile = await session.get(Profile, avatar_profile.user_id)
        assert profile.avatar_url == avatar_url


@pytest.mark.parametrize(
    "size, expected_status",
    [
        pytest.param(32, 422, id="damaged"),
        pytest.param(5 * 1024**2 + 1, 413, id="oversized"),
    ],
)
async def test_avatar_rejects_invalid_upload_without_saving(
    client, database, avatar_profile, size, expected_status
):
    response = await client.post(
        "/users/me/avatar",
        headers=avatar_profile.headers,
        files={"file": ("invalid.png", b"x" * size, "image/png")},
    )

    assert response.status_code == expected_status
    assert list(avatar_profile.directory.iterdir()) == []
    async with database.sessions() as session:
        profile = await session.get(Profile, avatar_profile.user_id)
        assert profile.avatar_url is None


async def test_missing_public_avatar_returns_not_found(client, avatar_profile):
    response = await client.get(f"/users/avatars/{uuid4()}")

    assert response.status_code == 404


@pytest_asyncio.fixture(loop_scope="module")
async def nyt_movie(database):
    async with database.sessions() as session, session.begin():
        movie = Movie(
            tmdb_id=601,
            title="Орбита",
            original_title="The Orbit",
            release_date=date(2020, 4, 8),
        )
        session.add(movie)
        await session.flush()
    return movie


@pytest.fixture
def nyt_article():
    return {
        "_id": "nyt://article/1",
        "web_url": "https://www.nytimes.com/movies/orbit.html?source=archive",
        "headline": {"main": "Orbit review"},
        "byline": {"original": "By Alex Critic"},
        "abstract": "An excerpt from the review",
        "pub_date": "2020-04-08T12:00:00Z",
        "section_name": "Movies",
        "type_of_material": "Review",
        "keywords": [{"name": "title", "value": "Orbit, The (2020) (Movie)"}],
    }


@pytest.fixture
def nyt_archive(monkeypatch):
    from app.services import nyt_import_service

    search_reviews = AsyncMock(return_value=[])

    @asynccontextmanager
    async def open_client():
        yield SimpleNamespace(search_reviews=search_reviews)

    monkeypatch.setattr(nyt_import_service, "open_nyt_client", open_client)
    return search_reviews


async def test_nyt_archive_saves_matching_review_and_marks_movie_scanned(
    client, database, nyt_movie, nyt_article, nyt_archive
):
    from app.services.nyt_catalog_service import sync_next_nyt_movie

    nyt_archive.return_value = [nyt_article]

    assert await sync_next_nyt_movie() == 1

    nyt_archive.assert_awaited_once_with("The Orbit", year=2020, page=0)
    async with database.sessions() as session:
        scanned = await session.get(Movie, nyt_movie.id)
        assert scanned.nyt_scanned is True
        review = await session.scalar(select(CriticReview))
        assert review.external_id == nyt_article["_id"]
    response = await client.get(f"/movies/{nyt_movie.id}/critic-reviews")
    assert response.status_code == 200
    [review] = response.json()["results"]
    assert review["source"]["name"] == "The New York Times"
    assert review["critic"]["name"] == "Alex Critic"
    assert review["language"] == "en"
    assert review["excerpt"] == nyt_article["abstract"]
    assert review["external_url"] == nyt_article["web_url"].split("?")[0]


async def test_nyt_archive_marks_empty_result_and_does_not_rescan(
    database, nyt_movie, nyt_archive
):
    from app.services.nyt_catalog_service import sync_next_nyt_movie

    assert await sync_next_nyt_movie() == 0
    async with database.sessions() as session:
        scanned = await session.get(Movie, nyt_movie.id)
        assert scanned.nyt_scanned is True
        assert await session.scalar(select(CriticReview.id)) is None
    nyt_archive.assert_awaited()
    nyt_archive.reset_mock()

    assert await sync_next_nyt_movie() == 0
    nyt_archive.assert_not_awaited()


async def test_nyt_archive_defers_movie_without_release_date(
    database, nyt_movie, nyt_archive
):
    from app.services.nyt_catalog_service import sync_next_nyt_movie

    async with database.sessions() as session, session.begin():
        movie = await session.get(Movie, nyt_movie.id)
        movie.release_date = None

    assert await sync_next_nyt_movie() == 0

    nyt_archive.assert_not_awaited()
    async with database.sessions() as session:
        movie = await session.get(Movie, nyt_movie.id)
        assert movie.nyt_scanned is False


async def test_nyt_archive_retries_movie_after_failed_search(
    database, nyt_movie, nyt_article, nyt_archive
):
    from app.services.nyt_catalog_service import (
        run_nyt_catalog_sync,
        sync_next_nyt_movie,
    )

    nyt_archive.side_effect = HTTPException(502, "NYT temporarily unavailable")

    await run_nyt_catalog_sync()

    nyt_archive.assert_awaited_once()
    async with database.sessions() as session:
        movie = await session.get(Movie, nyt_movie.id)
        assert movie.nyt_scanned is False
        assert await session.scalar(select(CriticReview.id)) is None

    nyt_archive.side_effect = None
    nyt_archive.return_value = [nyt_article]
    assert await sync_next_nyt_movie() == 1
    async with database.sessions() as session:
        movie = await session.get(Movie, nyt_movie.id)
        assert movie.nyt_scanned is True


async def test_nyt_archive_skips_review_already_present_in_database(
    database, nyt_movie, nyt_article, nyt_archive
):
    from app.services.nyt_catalog_service import sync_next_nyt_movie
    from app.services.nyt_import_service import import_nyt_reviews

    nyt_archive.return_value = [nyt_article]
    async with database.sessions() as session:
        imported = await import_nyt_reviews(session, [nyt_movie.id])
        assert imported.imported == 1
        review_id = await session.scalar(select(CriticReview.id))

    assert await sync_next_nyt_movie() == 0

    async with database.sessions() as session:
        assert (await session.scalars(select(CriticReview.id))).all() == [review_id]
        movie = await session.get(Movie, nyt_movie.id)
        assert movie.nyt_scanned is True


async def test_nyt_archive_skips_ambiguous_match_across_catalog(
    database, nyt_movie, nyt_article, nyt_archive
):
    from app.services.nyt_catalog_service import sync_next_nyt_movie

    async with database.sessions() as session, session.begin():
        another = Movie(
            tmdb_id=602,
            title="Другая орбита",
            original_title="Orbit",
            release_date=date(2021, 4, 8),
        )
        session.add(another)
        await session.flush()
    nyt_article["keywords"] = [{"name": "title", "value": "Orbit (Movie)"}]
    nyt_archive.return_value = [nyt_article]

    assert await sync_next_nyt_movie() == 0

    nyt_archive.assert_awaited()
    async with database.sessions() as session:
        assert await session.scalar(select(CriticReview.id)) is None
        first = await session.get(Movie, nyt_movie.id)
        second = await session.get(Movie, another.id)
        assert first.nyt_scanned is True
        assert second.nyt_scanned is False


async def test_movie_rating_aggregate_rounds_to_two_decimals(client, database, records):
    _, movie_id = records
    async with database.sessions() as session, session.begin():
        voters = [
            User(
                username=f"voter_{number}",
                email=f"voter_{number}@example.com",
                hashed_password="test-only",
            )
            for number in range(3)
        ]
        session.add_all(voters)
        await session.flush()
        session.add_all(
            Rating(user_id=voter.id, movie_id=movie_id, score=score)
            for voter, score in zip(voters, (8, 8, 7), strict=True)
        )

    response = await client.get(f"/movies/{movie_id}")

    assert response.status_code == 200
    assert response.json()["average_rating"] == 7.67
    assert response.json()["ratings_count"] == 3


async def test_private_profile_rating_contributes_without_revealing_the_voter(
    client, database, records, rating_headers
):
    user_id, movie_id = records
    async with database.sessions() as session, session.begin():
        session.add(Profile(user_id=user_id, is_private=True))
    rated = await client.put(
        f"/movies/{movie_id}/rating", headers=rating_headers, json={"score": 9}
    )
    assert rated.status_code == 200

    public = await client.get(f"/movies/{movie_id}")
    hidden = await client.get("/users/reviewer/ratings")
    missing = await client.get("/users/missing_user/ratings")

    assert public.status_code == 200
    assert public.json()["average_rating"] == 9
    assert public.json()["ratings_count"] == 1
    assert "reviewer" not in public.text
    assert str(user_id) not in public.text
    assert hidden.status_code == missing.status_code == 404
    assert hidden.json() == missing.json()


async def test_movie_import_persists_original_tmdb_rating_on_cached_card(
    client, database, catalog_tmdb, tmdb_details_payload
):
    tmdb_details_payload.update(vote_average=7.325, vote_count=1450)
    catalog_tmdb.use_upstream(lambda request: httpx.Response(200, json=tmdb_details_payload))

    opened = await client.get("/movies/tmdb/603")

    assert opened.status_code == 200
    movie_id = opened.json()["id"]
    async with database.sessions() as session:
        movie = await session.get(Movie, movie_id)
        assert float(movie.tmdb_vote_average) == 7.325
        assert movie.tmdb_vote_count == 1450
        assert movie.tmdb_rating_updated_at is not None
    cached = await client.get(f"/movies/{movie_id}")
    assert cached.status_code == 200
    assert cached.json() == opened.json()
    assert cached.json()["tmdb_vote_average"] == 7.325
    assert cached.json()["tmdb_vote_count"] == 1450
    assert cached.json()["average_rating"] is None
    assert len(catalog_tmdb.upstream_requests) == 1


@pytest.mark.parametrize("list_type", ["watchlist", "watched", "favorite"])
async def test_guest_cannot_add_movie_or_alter_saved_entries(
    client, database, records, rating_headers, list_type
):
    user_id, movie_id = records
    endpoint = f"/movies/{movie_id}/lists"
    existing = await client.post(endpoint, headers=rating_headers, json={"list_type": "watched"})
    assert existing.status_code == 201

    denied = await client.post(endpoint, json={"list_type": list_type})

    assert denied.status_code == 401
    async with database.sessions() as session:
        entries = (await session.scalars(select(UserMovieEntry))).all()
        assert [(entry.user_id, entry.movie_id, entry.list_type) for entry in entries] == [
            (user_id, movie_id, "watched")
        ]


@pytest.mark.parametrize("text_value", ["", " \t\n", "review\x00text"])
async def test_user_review_creation_rejects_invalid_text(
    client, database, records, rating_headers, text_value
):
    _, movie_id = records
    response = await client.post(
        f"/movies/{movie_id}/reviews",
        headers=rating_headers,
        json={"text": text_value},
    )

    assert response.status_code == 422
    assert any(error["loc"] == ["body", "text"] for error in response.json()["detail"])
    async with database.sessions() as session:
        assert await session.scalar(select(UserReview.id)) is None


async def test_guest_cannot_publish_user_review(client, database, records):
    _, movie_id = records
    response = await client.post(f"/movies/{movie_id}/reviews", json={"text": "Guest review"})

    assert response.status_code == 401
    async with database.sessions() as session:
        assert await session.scalar(select(UserReview.id)) is None


async def test_public_user_reviews_paging_has_stable_order_and_totals(
    client, database, records
):
    _, movie_id = records
    async with database.sessions() as session, session.begin():
        authors = [
            User(username=f"author_{i}", email=f"author_{i}@example.com", hashed_password="test-only")
            for i in range(11)
        ]
        session.add_all(authors)
        await session.flush()
        reviews = [
            UserReview(user_id=author.id, movie_id=movie_id, text=f"Review {i}")
            for i, author in enumerate(authors)
        ]
        session.add_all(reviews)
        await session.flush()
    review_ids = sorted((review.id for review in reviews), reverse=True)

    for page, expected_ids in [(1, review_ids[:10]), (2, review_ids[10:]), (3, [])]:
        response = await client.get(f"/movies/{movie_id}/reviews", params={"page": page})
        assert response.status_code == 200
        body = response.json()
        assert body["page"] == page
        assert body["total_results"] == 11
        assert body["total_pages"] == 2
        assert [review["id"] for review in body["results"]] == expected_ids


@pytest_asyncio.fixture(loop_scope="module")
async def profile_relationship_users(database, records, rating_headers):
    owner_id, movie_id = records
    async with database.sessions() as session, session.begin():
        other = User(username="other_user", email="other@example.com", hashed_password="test-only")
        session.add(other)
        session.add(Profile(user_id=owner_id, display_name="Original name", bio="Private bio"))
        await session.flush()
        session.add(Profile(user_id=other.id, display_name="Other name"))
    other_token = await issue_access_for_user(database, other.id)
    return SimpleNamespace(
        owner_id=owner_id,
        movie_id=movie_id,
        owner_headers=rating_headers,
        other_headers={"Authorization": f"Bearer {other_token}"},
    )


async def test_owner_reads_and_edits_only_own_profile(client, profile_relationship_users):
    users = profile_relationship_users
    own = await client.get("/users/reviewer", headers=users.owner_headers)
    assert own.status_code == 200
    assert own.json()["display_name"] == "Original name"
    assert own.json()["bio"] == "Private bio"

    edited = await client.patch(
        "/users/me/profile", headers=users.owner_headers, json={"display_name": "Updated"}
    )

    assert edited.status_code == 200
    public = await client.get("/users/reviewer")
    assert public.status_code == 200
    assert public.json()["display_name"] == "Updated"
    assert public.json()["bio"] == "Private bio"
    other = await client.get("/users/other_user")
    assert other.status_code == 200
    assert other.json()["display_name"] == "Other name"


async def test_private_profile_only_exposes_username_and_avatar(client, profile_relationship_users):
    users = profile_relationship_users
    closed = await client.patch(
        "/users/me/profile", headers=users.owner_headers, json={"is_private": True}
    )
    assert closed.status_code == 200
    assert closed.json()["is_private"] is True

    for headers in ({}, users.other_headers):
        limited = await client.get("/users/reviewer", headers=headers)
        assert limited.status_code == 200
        assert limited.json() == {"username": "reviewer", "avatar_url": None}
    owned = await client.get("/users/reviewer", headers=users.owner_headers)
    assert owned.status_code == 200
    assert owned.json()["bio"] == "Private bio"
    reopened = await client.patch(
        "/users/me/profile", headers=users.owner_headers, json={"is_private": False}
    )
    assert reopened.status_code == 200
    assert (await client.get("/users/reviewer")).json()["bio"] == "Private bio"


@pytest.mark.parametrize("section", ["ratings", "reviews"])
async def test_private_profile_history_visible_to_owner_and_confirmed_friend(
    client, database, profile_relationship_users, section
):
    users = profile_relationship_users
    async with database.sessions() as session, session.begin():
        profile = await session.get(Profile, users.owner_id)
        profile.is_private = True
        session.add_all([
            Rating(user_id=users.owner_id, movie_id=users.movie_id, score=8),
            UserReview(user_id=users.owner_id, movie_id=users.movie_id, text="Private history"),
        ])
    endpoint = f"/users/reviewer/{section}"
    owned = await client.get(endpoint, headers=users.owner_headers)
    assert owned.status_code == 200
    assert owned.json()["total_results"] == 1
    request = await client.post(
        f"/friends/requests/{users.owner_id}", headers=users.other_headers
    )
    assert request.status_code == 201
    request_id = request.json()["id"]
    pending = await client.get(endpoint, headers=users.other_headers)
    missing = await client.get(f"/users/missing_user/{section}", headers=users.other_headers)
    assert pending.status_code == missing.status_code == 404
    assert pending.json() == missing.json()

    accepted = await client.post(
        f"/friends/requests/{request_id}/accept", headers=users.owner_headers
    )
    assert accepted.status_code == 200
    shared = await client.get(endpoint, headers=users.other_headers)
    assert shared.status_code == 200
    assert shared.json() == owned.json()
    guest = await client.get(endpoint)
    assert guest.status_code == 404


async def test_user_search_omits_viewer_and_returns_only_public_fields(
    client, database, profile_relationship_users
):
    users = profile_relationship_users
    async with database.sessions() as session, session.begin():
        profile = await session.get(Profile, users.owner_id)
        profile.is_private = True

    response = await client.get(
        "/users", headers=users.other_headers, params={"q": "eR"}
    )

    assert response.status_code == 200
    assert response.json()["total_results"] == 1
    assert response.json()["results"] == [{"username": "reviewer", "avatar_url": None}]


async def test_only_recipient_can_reject_and_sender_can_resend(
    client, profile_relationship_users
):
    users = profile_relationship_users
    endpoint = f"/friends/requests/{users.owner_id}"
    first = await client.post(endpoint, headers=users.other_headers)
    assert first.status_code == 201
    request_id = first.json()["id"]
    for decision in ("accept", "reject"):
        denied = await client.post(
            f"/friends/requests/{request_id}/{decision}", headers=users.other_headers
        )
        assert denied.status_code == 404
    rejected = await client.post(
        f"/friends/requests/{request_id}/reject", headers=users.owner_headers
    )
    assert rejected.status_code == 200
    assert rejected.json()["status"] == "rejected"

    resent = await client.post(endpoint, headers=users.other_headers)

    assert resent.status_code == 201
    assert resent.json()["id"] == request_id
    assert resent.json()["status"] == "pending"
    incoming = await client.get("/friends/requests", headers=users.owner_headers)
    assert incoming.status_code == 200
    assert [item["id"] for item in incoming.json()["results"]] == [request_id]


async def test_admin_review_filter_excludes_other_movies_before_counting(
    client, database, critic_admin_headers, critic_review_payload
):
    first_movie_id = critic_review_payload["movie_id"]
    async with database.sessions() as session, session.begin():
        other_movie = Movie(tmdb_id=12346, title="Another movie")
        source = CriticSource(name="Inactive source", is_active=False)
        session.add_all([other_movie, source])
        await session.flush()
        reviews = [
            CriticReview(
                movie_id=first_movie_id,
                source_id=source.id,
                language="en",
                moderation_status="pending",
                external_url=f"https://example.com/first/{index}",
                excerpt="Review of first movie",
            )
            for index in range(11)
        ]
        session.add_all(reviews)
        session.add(CriticReview(
            movie_id=other_movie.id,
            source_id=source.id,
            language="en",
            moderation_status="published",
            external_url="https://example.com/other",
            excerpt="Review of another movie",
        ))
        await session.flush()
    ids = sorted((review.id for review in reviews), reverse=True)

    for page, expected_ids in [(1, ids[:10]), (2, ids[10:])]:
        response = await client.get(
            "/admin/critic-reviews",
            headers=critic_admin_headers,
            params={"movie_id": first_movie_id, "page": page},
        )
        assert response.status_code == 200
        body = response.json()
        assert body["total_results"] == 11
        assert body["total_pages"] == 2
        assert [review["id"] for review in body["results"]] == expected_ids


def tmdb_recommendation(tmdb_id, *, adult=False):
    return {"id": tmdb_id, "title": f"Movie {tmdb_id}", "adult": adult}


def tmdb_recommendations_page(page, results, total_pages=1):
    return httpx.Response(
        200,
        json={
            "page": page,
            "results": results,
            "total_pages": total_pages,
            "total_results": len(results) if total_pages == 1 else total_pages * 20,
        },
    )


async def test_similar_movies_use_two_rank_groups_and_reload_without_saving(
    client, database, records, catalog_tmdb, monkeypatch
):
    from app.services import similar_movie_service

    _, movie_id = records
    monkeypatch.setattr(
        similar_movie_service, "sample", lambda pool, amount: pool[len(pool) - amount:]
    )
    monkeypatch.setattr(
        similar_movie_service, "shuffle", lambda result: result.reverse()
    )

    def upstream(request):
        page = int(request.url.params["page"])
        start = (page - 1) * 20 + 1
        movies = [
            tmdb_recommendation(2000 + position)
            for position in range(start, start + 20)
        ]
        return tmdb_recommendations_page(page, movies, total_pages=9)

    catalog_tmdb.use_upstream(upstream)
    endpoint = f"/movies/{movie_id}/similar"
    expected_ids = list(range(2150, 2138, -1)) + [2020, 2019, 2018]
    for _ in range(2):
        response = await client.get(endpoint)
        assert response.status_code == 200
        assert response.headers["Cache-Control"] == "no-store"
        assert [movie["tmdb_id"] for movie in response.json()["results"]] == expected_ids

    requests = catalog_tmdb.upstream_requests
    assert len(requests) == 16
    assert {request.url.path for request in requests} == {"/3/movie/12345/recommendations"}
    for batch_start in (0, 8):
        batch = requests[batch_start : batch_start + 8]
        assert {int(request.url.params["page"]) for request in batch} == set(range(1, 9))
    async with database.sessions() as session:
        assert (await session.scalars(select(Movie.id))).all() == [movie_id]


@pytest.mark.parametrize("candidate_count, expected_count", [(2, 2), (17, 15)])
async def test_similar_movies_filter_and_fill_from_remaining_candidates(
    client, records, catalog_tmdb, candidate_count, expected_count
):
    _, movie_id = records
    eligible_ids = set(range(100, 100 + candidate_count))
    results = [
        tmdb_recommendation(12345),
        tmdb_recommendation(9, adult=True),
        tmdb_recommendation(100),
        *(tmdb_recommendation(tmdb_id) for tmdb_id in sorted(eligible_ids)),
    ]
    catalog_tmdb.use_upstream(lambda request: tmdb_recommendations_page(1, results))

    response = await client.get(f"/movies/{movie_id}/similar")

    assert response.status_code == 200
    selected_ids = [movie["tmdb_id"] for movie in response.json()["results"]]
    assert len(selected_ids) == len(set(selected_ids)) == expected_count
    assert set(selected_ids) <= eligible_ids


@pytest.mark.parametrize("failure", ["upstream-error", "wrong-page"])
async def test_similar_movies_reject_incomplete_upstream_results(
    client, records, catalog_tmdb, failure
):
    _, movie_id = records

    def upstream(request):
        if request.url.params["page"] == "1":
            return tmdb_recommendations_page(1, [tmdb_recommendation(211)], total_pages=2)
        if failure == "upstream-error":
            return httpx.Response(503)
        return tmdb_recommendations_page(1, [tmdb_recommendation(212)], total_pages=2)

    catalog_tmdb.use_upstream(upstream)

    response = await client.get(f"/movies/{movie_id}/similar")

    assert response.status_code == 502
    assert set(response.json()) == {"detail"}
    pages = [request.url.params["page"] for request in catalog_tmdb.upstream_requests]
    assert pages == ["1", "2"]


async def test_similar_movies_require_saved_source_movie(client, catalog_tmdb):
    response = await client.get("/movies/2147483647/similar")

    assert response.status_code == 404
    assert catalog_tmdb.upstream_requests == []


async def test_friends_list_only_contains_confirmed_connections(
    client, profile_relationship_users
):
    users = profile_relationship_users
    request_path = f"/friends/requests/{users.owner_id}"
    pending = await client.post(request_path, headers=users.other_headers)
    assert pending.status_code == 201
    request_id = pending.json()["id"]
    for status in ("pending", "rejected"):
        if status == "rejected":
            rejected = await client.post(
                f"/friends/requests/{request_id}/reject", headers=users.owner_headers
            )
            assert rejected.status_code == 200
        listed = await client.get("/friends", headers=users.owner_headers)
        assert listed.status_code == 200
        assert listed.json()["total_results"] == 0
        assert listed.json()["results"] == []

    resent = await client.post(request_path, headers=users.other_headers)
    assert resent.status_code == 201
    accepted = await client.post(
        f"/friends/requests/{request_id}/accept", headers=users.owner_headers
    )
    assert accepted.status_code == 200

    for headers, username in (
        (users.owner_headers, "other_user"),
        (users.other_headers, "reviewer"),
    ):
        friends = await client.get("/friends", headers=headers)
        assert friends.status_code == 200
        assert friends.json()["total_results"] == 1
        assert [friend["username"] for friend in friends.json()["results"]] == [username]

    removed = await client.delete(
        f"/friends/{users.owner_id}", headers=users.other_headers
    )
    assert removed.status_code == 204
    listed = await client.get("/friends", headers=users.owner_headers)
    assert listed.status_code == 200
    assert listed.json()["results"] == []


@pytest.mark.parametrize("was_spoiler", [False, True])
async def test_review_author_can_toggle_spoiler_without_changing_text(
    client, records, rating_headers, was_spoiler
):
    _, movie_id = records
    endpoint = f"/movies/{movie_id}/reviews"
    created = await client.post(
        endpoint,
        headers=rating_headers,
        json={"text": "Original review", "contains_spoilers": was_spoiler},
    )
    assert created.status_code == 201
    original = created.json()

    updated = await client.patch(
        f"/reviews/{original['id']}",
        headers=rating_headers,
        json={"contains_spoilers": not was_spoiler},
    )

    assert updated.status_code == 200
    assert updated.json()["contains_spoilers"] is not was_spoiler
    for field in ("id", "movie_id", "text", "created_at"):
        assert updated.json()[field] == original[field]
    public = await client.get(endpoint)
    assert public.status_code == 200
    [review] = public.json()["results"]
    assert review["id"] == original["id"]
    assert review["contains_spoilers"] is not was_spoiler


@pytest.mark.parametrize(
    "field, value",
    [
        ("source_name", "  The New York Times  "),
        ("external_url", "https://www.nytimes.com/movies/review.html"),
        ("original_score", 4),
        ("score_scale", 5),
        ("normalized_score", 80),
        ("rating", 4),
        ("verdict", "Recommended"),
    ],
)
async def test_manual_critic_review_rejects_nyt_and_structured_ratings(
    client, database, critic_admin_headers, critic_review_payload, field, value
):
    response = await client.post(
        "/admin/critic-reviews",
        headers=critic_admin_headers,
        json={**critic_review_payload, field: value},
    )

    assert response.status_code == 422
    assert any(error["loc"] == ["body", field] for error in response.json()["detail"])
    async with database.sessions() as session:
        assert await session.scalar(select(CriticReview.id)) is None
        assert await session.scalar(select(CriticSource.id)) is None


@pytest.fixture
def nyt_http(monkeypatch):
    from app.integrations import nyt
    from app.services import nyt_import_service, nyt_sync_service

    steady_ticks = count(start=0, step=15)
    monkeypatch.setattr(
        nyt, "time", SimpleNamespace(monotonic=lambda: next(steady_ticks))
    )
    monkeypatch.setattr(nyt, "next_request_at", 0)
    config = nyt.NYTSettings(_env_file=None, nyt_api_key=SecretStr("local-nyt-test-key"))
    requests = []

    def use_upstream(handler):
        def capture(request):
            requests.append(request)
            return handler(request)

        open_client = partial(
            nyt.open_nyt_client, config=config, transport=httpx.MockTransport(capture)
        )
        monkeypatch.setattr(nyt_import_service, "open_nyt_client", open_client)
        monkeypatch.setattr(nyt_sync_service, "open_nyt_client", open_client)

    def unexpected_request(request):
        pytest.fail(f"Unexpected NYT request for {request.url.path}")

    use_upstream(unexpected_request)
    return SimpleNamespace(use_upstream=use_upstream, requests=requests)


@pytest.fixture
def nyt_publication_days(monkeypatch):
    from app.services import nyt_sync_service

    today = datetime(2026, 12, 3, 12, tzinfo=UTC)
    monkeypatch.setattr(
        nyt_sync_service, "datetime", SimpleNamespace(now=lambda tz: today.astimezone(tz))
    )
    return today.date() - timedelta(days=2), today.date() - timedelta(days=1)


def nyt_publication_page(articles, total):
    return httpx.Response(
        200, json={"status": "OK", "response": {"docs": articles, "meta": {"hits": total}}}
    )


async def test_nyt_daily_import_processes_completed_days_and_scanned_movies(
    database, nyt_movie, nyt_article, nyt_http, nyt_publication_days
):
    from app.repositories.sync_state_repository import NYT_SYNC_NAME
    from app.services.nyt_sync_service import sync_new_nyt_reviews

    first_day, last_day = nyt_publication_days
    last_day_param = last_day.strftime("%Y%m%d")
    nyt_article["pub_date"] = f"{last_day.isoformat()}T12:00:00Z"
    async with database.sessions() as session, session.begin():
        movie = await session.get(Movie, nyt_movie.id)
        movie.nyt_scanned = True

    def upstream(request):
        if request.url.params["begin_date"] == last_day_param:
            return nyt_publication_page([nyt_article], 1)
        return nyt_publication_page([], 0)

    nyt_http.use_upstream(upstream)

    assert await sync_new_nyt_reviews() == 1
    assert await sync_new_nyt_reviews() == 0

    assert [
        (
            request.url.params["begin_date"],
            request.url.params["end_date"],
            request.url.params["page"],
        )
        for request in nyt_http.requests
    ] == [
        (first_day.strftime("%Y%m%d"), first_day.strftime("%Y%m%d"), "0"),
        (last_day_param, last_day_param, "0"),
    ]
    async with database.sessions() as session:
        state = await session.get(ExternalSyncState, NYT_SYNC_NAME)
        assert state.initial_sync_date == first_day
        assert state.last_synced_date == last_day
        review = await session.scalar(select(CriticReview))
        assert review.movie_id == nyt_movie.id
        assert review.external_id == nyt_article["_id"]


async def test_nyt_daily_retries_incomplete_day_without_duplicating_saved_page(
    database, nyt_movie, nyt_article, nyt_http, nyt_publication_days
):
    from app.repositories.sync_state_repository import NYT_SYNC_NAME
    from app.services.nyt_sync_service import (
        run_nyt_daily_sync,
        sync_new_nyt_reviews,
    )

    previous_day, next_day = nyt_publication_days
    previous_param = previous_day.strftime("%Y%m%d")
    next_param = next_day.strftime("%Y%m%d")
    async with database.sessions() as session, session.begin():
        session.add(
            ExternalSyncState(
                name=NYT_SYNC_NAME,
                initial_sync_date=previous_day,
                last_synced_date=previous_day,
            )
        )
    nyt_article["pub_date"] = f"{next_day.isoformat()}T12:00:00Z"
    next_article = {
        **nyt_article,
        "_id": "nyt://article/2",
        "web_url": "https://www.nytimes.com/movies/orbit-second.html",
    }
    fail_last_page = True

    def upstream(request):
        if request.url.params["begin_date"] == previous_param:
            return nyt_publication_page([], 0)
        if request.url.params["page"] == "0":
            return nyt_publication_page([nyt_article, *({} for _ in range(9))], 11)
        if fail_last_page:
            return httpx.Response(503)
        return nyt_publication_page([next_article], 11)

    nyt_http.use_upstream(upstream)

    await run_nyt_daily_sync()

    async with database.sessions() as session:
        state = await session.get(ExternalSyncState, NYT_SYNC_NAME)
        assert state.last_synced_date == previous_day
        first_review = await session.scalar(select(CriticReview))
        assert first_review.external_id == nyt_article["_id"]
        first_review_id = first_review.id

    fail_last_page = False
    assert await sync_new_nyt_reviews() == 1

    assert [
        (request.url.params["begin_date"], request.url.params["page"])
        for request in nyt_http.requests
    ] == [(previous_param, "0"), (next_param, "0"), (next_param, "1")] * 2
    async with database.sessions() as session:
        state = await session.get(ExternalSyncState, NYT_SYNC_NAME)
        assert state.last_synced_date == next_day
        query = select(CriticReview).order_by(CriticReview.id)
        reviews = (await session.scalars(query)).all()
        assert [review.external_id for review in reviews] == [
            nyt_article["_id"],
            next_article["_id"],
        ]
        assert reviews[0].id == first_review_id
        assert {review.movie_id for review in reviews} == {nyt_movie.id}


async def test_nyt_429_defers_archive_requests_for_one_day(
    database, nyt_movie, nyt_article, nyt_http, monkeypatch
):
    from app.integrations import nyt
    from app.services.nyt_catalog_service import (
        run_nyt_catalog_sync,
        sync_next_nyt_movie,
    )

    clock = SimpleNamespace(seconds=1000)
    monkeypatch.setattr(nyt, "time", SimpleNamespace(monotonic=lambda: clock.seconds))
    nyt_http.use_upstream(lambda request: httpx.Response(429))

    await run_nyt_catalog_sync()
    clock.seconds += 24 * 60 * 60 - 60
    await run_nyt_catalog_sync()

    assert len(nyt_http.requests) == 1
    async with database.sessions() as session:
        assert (await session.get(Movie, nyt_movie.id)).nyt_scanned is False
        assert await session.scalar(select(CriticReview.id)) is None

    clock.seconds += 60
    nyt_http.use_upstream(lambda request: nyt_publication_page([nyt_article], 1))
    assert await sync_next_nyt_movie() == 1
    assert len(nyt_http.requests) == 2
    async with database.sessions() as session:
        assert (await session.get(Movie, nyt_movie.id)).nyt_scanned is True


@pytest.mark.parametrize("job", ["archive", "daily"])
async def test_nyt_job_skips_when_another_worker_owns_lease(
    database, nyt_movie, nyt_http, job
):
    from app.repositories.sync_state_repository import (
        NYT_SYNC_NAME,
        acquire_nyt_sync_lease,
        release_nyt_sync_lease,
    )
    from app.services.nyt_catalog_service import (
        NYT_CATALOG_SYNC_NAME,
        sync_next_nyt_movie,
    )
    from app.services.nyt_sync_service import sync_new_nyt_reviews

    lease, synchronize = {
        "archive": (NYT_CATALOG_SYNC_NAME, sync_next_nyt_movie),
        "daily": (NYT_SYNC_NAME, sync_new_nyt_reviews),
    }[job]
    token = uuid4()
    async with database.sessions() as session:
        assert await acquire_nyt_sync_lease(session, token, lease)
        try:
            assert await synchronize() == 0
            assert nyt_http.requests == []
            state = await session.get(ExternalSyncState, lease)
            assert state.lease_token == token
            assert state.last_synced_date is None
            assert (await session.get(Movie, nyt_movie.id)).nyt_scanned is False
        finally:
            await release_nyt_sync_lease(session, token, lease)
