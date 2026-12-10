from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import get_current_user
from app.core.tokens import REFRESH_TOKEN_LIFETIME, REMEMBERED_REFRESH_TOKEN_LIFETIME
from app.db.database import get_db
from app.db.models import User
from app.schemas.auth import (
    CurrentUserResponse,
    TokenResponse,
    UserLogin,
    UserRegister,
    UserRegisterResponse,
)
from app.services.auth_service import (
    authenticate_user,
    refresh_access_token,
    register_user,
    revoke_refresh_token,
)

router = APIRouter(prefix="/auth", tags=["auth"])
REFRESH_COOKIE = "movie_service_refresh_token"


def require_same_origin_header(request: Request) -> None:
    if request.headers.get("X-Requested-With") != "XMLHttpRequest":
        raise HTTPException(status_code=403, detail="Отсутствует защитный заголовок")


@router.post("/register", status_code=201, response_model=UserRegisterResponse)
async def register(
    user: UserRegister, session: Annotated[AsyncSession, Depends(get_db)]
):
    return await register_user(user, session)


@router.post("/login", response_model=TokenResponse)
async def login(
    user: UserLogin,
    request: Request,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_db)],
):
    access_token, refresh_token = await authenticate_user(user, session)
    response.set_cookie(
        REFRESH_COOKIE,
        refresh_token,
        max_age=(
            int(REMEMBERED_REFRESH_TOKEN_LIFETIME.total_seconds())
            if user.remember_me
            else None
        ),
        httponly=True,
        secure=request.url.scheme == "https",
        samesite="strict",
        path="/",
    )
    response.headers["Cache-Control"] = "no-store"
    return {"access_token": access_token, "token_type": "bearer"}


@router.post(
    "/refresh",
    response_model=TokenResponse,
    dependencies=[Depends(require_same_origin_header)],
)
async def refresh(
    request: Request,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_db)],
):
    access_token = await refresh_access_token(
        request.cookies.get(REFRESH_COOKIE), session
    )
    response.headers["Cache-Control"] = "no-store"
    return {"access_token": access_token, "token_type": "bearer"}


@router.post(
    "/logout", status_code=204, dependencies=[Depends(require_same_origin_header)]
)
async def logout(
    request: Request,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_db)],
):
    await revoke_refresh_token(request.cookies.get(REFRESH_COOKIE), session)
    response.delete_cookie(
        REFRESH_COOKIE,
        path="/",
        httponly=True,
        secure=request.url.scheme == "https",
        samesite="strict",
    )
    response.headers["Cache-Control"] = "no-store"


@router.get("/me", response_model=CurrentUserResponse)
async def me(response: Response, user: Annotated[User, Depends(get_current_user)]):
    response.headers["Cache-Control"] = "no-store"
    return user
