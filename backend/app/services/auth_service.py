from datetime import UTC, datetime
from uuid import uuid4

from fastapi import HTTPException, status
from pydantic import EmailStr, TypeAdapter, ValidationError
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.core.security import hash_password, verify_password
from app.core.tokens import (
    REFRESH_TOKEN_LIFETIME,
    REMEMBERED_REFRESH_TOKEN_LIFETIME,
    create_access_token,
    create_refresh_token,
    hash_refresh_token,
)
from app.db.models import User
from app.repositories.user_repository import (
    UserAlreadyExistsError,
    create_user,
    get_user_by_email,
    get_user_by_username,
)
from app.schemas.auth import UserLogin, UserRegister

email_adapter = TypeAdapter(EmailStr)
dummy_password_hash = hash_password("dummy-password-for-timing")


async def register_user(user: UserRegister, session: AsyncSession):
    hashed_password = await run_in_threadpool(hash_password, user.password)
    try:
        await create_user(session, user.username, str(user.email), hashed_password)
    except UserAlreadyExistsError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    return {
        "username": user.username,
        "email": user.email,
    }


async def authenticate_user(user: UserLogin, session: AsyncSession):
    if "@" in user.identifier:
        try:
            email = email_adapter.validate_python(user.identifier)
        except ValidationError:
            existing_user = None
        else:
            existing_user = await get_user_by_email(session, str(email))
    else:
        existing_user = await get_user_by_username(session, user.identifier)

    password_hash = (
        existing_user.hashed_password if existing_user else dummy_password_hash
    )
    password_matches = await run_in_threadpool(
        verify_password, user.password, password_hash
    )
    if existing_user is None or not existing_user.is_active or not password_matches:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Неверный username/email или пароль",
            headers={"WWW-Authenticate": "Bearer"},
        )

    refresh_token = create_refresh_token()
    refresh_token_lifetime = (
        REMEMBERED_REFRESH_TOKEN_LIFETIME
        if user.remember_me
        else REFRESH_TOKEN_LIFETIME
    )
    session_id = uuid4()
    await session.execute(
        update(User)
        .where(User.id == existing_user.id)
        .values(
            auth_session_id=session_id,
            refresh_token_hash=hash_refresh_token(refresh_token),
            refresh_token_expires_at=datetime.now(UTC) + refresh_token_lifetime,
        )
    )
    await session.commit()
    return create_access_token(str(existing_user.id), str(session_id)), refresh_token


async def refresh_access_token(token: str | None, session: AsyncSession) -> str:
    if not token or len(token) != 43:
        raise HTTPException(status_code=401, detail="Необходимо войти в аккаунт")
    result = await session.execute(
        select(User.id, User.auth_session_id).where(
            User.refresh_token_hash == hash_refresh_token(token),
            User.refresh_token_expires_at > datetime.now(UTC),
            User.is_active.is_(True),
            User.auth_session_id.is_not(None),
        )
    )
    user_session = result.one_or_none()
    if user_session is None:
        raise HTTPException(status_code=401, detail="Необходимо войти в аккаунт")
    user_id, session_id = user_session
    return create_access_token(str(user_id), str(session_id))


async def revoke_refresh_token(token: str | None, session: AsyncSession) -> None:
    if token and len(token) == 43:
        await session.execute(
            update(User)
            .where(User.refresh_token_hash == hash_refresh_token(token))
            .values(
                auth_session_id=None,
                refresh_token_hash=None,
                refresh_token_expires_at=None,
            )
        )
        await session.commit()
