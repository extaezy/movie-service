from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Response, UploadFile
from fastapi.responses import FileResponse
from pydantic import StringConstraints
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.api.dependencies import get_current_user, get_optional_current_user
from app.core.search import MAX_SEARCH_QUERY_LENGTH
from app.db.database import get_db
from app.db.models import Profile, User
from app.repositories.profile_repository import (
    get_profile,
    get_user_ratings,
    get_user_reviews,
    update_profile,
)
from app.repositories.user_repository import search_users
from app.schemas.reviews import ReviewPage
from app.schemas.users import (
    ProfileResponse,
    ProfileUpdate,
    PublicProfileResponse,
    UserRatingPage,
    UserSearchPage,
)
from app.services.avatar_service import (
    AVATAR_DIRECTORY,
    AVATAR_MAX_BYTES,
    remove_avatar,
    save_avatar,
)

router = APIRouter(prefix="/users", tags=["users"])
Username = Annotated[str, Path(min_length=4, max_length=20)]
DatabaseSession = Annotated[AsyncSession, Depends(get_db)]
OptionalUser = Annotated[User | None, Depends(get_optional_current_user)]
PageNumber = Annotated[int, Query(ge=1, le=2147483647)]
OPTIONAL_SECURITY = {"security": [{}, {"HTTPBearer": []}]}
PRIVATE_HEADERS = {"Cache-Control": "no-store"}


@router.get("", response_model=UserSearchPage)
async def find_users(
    user: Annotated[User, Depends(get_current_user)],
    session: DatabaseSession,
    response: Response,
    q: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=1, max_length=MAX_SEARCH_QUERY_LENGTH
        ),
        Query(),
    ],
    page: PageNumber = 1,
) -> UserSearchPage:
    response.headers.update(PRIVATE_HEADERS)
    return await search_users(session, user.id, q, page=page)


@router.post("/me/avatar", response_model=ProfileResponse)
async def upload_avatar(
    file: UploadFile,
    user: Annotated[User, Depends(get_current_user)],
    session: DatabaseSession,
    response: Response,
) -> ProfileResponse:
    try:
        data = await file.read(AVATAR_MAX_BYTES + 1)
    finally:
        await file.close()
    if len(data) > AVATAR_MAX_BYTES:
        raise HTTPException(413, "Фотография должна быть не больше 5 МБ")
    _, avatar_url = await run_in_threadpool(save_avatar, data)
    committed = False
    try:
        profile = await session.get(Profile, user.id, with_for_update=True)
        if profile is None:
            raise HTTPException(404, "Профиль не найден", headers=PRIVATE_HEADERS)
        old_avatar = profile.avatar_url
        profile.avatar_url = avatar_url
        await session.commit()
        committed = True
        result = ProfileResponse(
            id=user.id,
            username=user.username,
            display_name=profile.display_name,
            bio=profile.bio,
            avatar_url=profile.avatar_url,
            is_private=profile.is_private,
        )
    finally:
        if not committed:
            await run_in_threadpool(remove_avatar, avatar_url)
    await run_in_threadpool(remove_avatar, old_avatar)
    response.headers.update(PRIVATE_HEADERS)
    return result


@router.get("/avatars/{avatar_id}")
async def read_avatar(avatar_id: UUID) -> FileResponse:
    path = AVATAR_DIRECTORY / f"{avatar_id}.jpg"
    if not path.is_file():
        raise HTTPException(404, "Фотография не найдена")
    return FileResponse(
        path, media_type="image/jpeg", headers={"X-Content-Type-Options": "nosniff"}
    )


@router.patch("/me/profile", response_model=ProfileResponse)
async def patch_profile(
    changes: ProfileUpdate,
    user: Annotated[User, Depends(get_current_user)],
    session: DatabaseSession,
    response: Response,
) -> ProfileResponse:
    profile = await update_profile(session, user.id, changes)
    if profile is None:
        raise HTTPException(404, "Профиль не найден", headers=PRIVATE_HEADERS)
    await session.commit()
    response.headers.update(PRIVATE_HEADERS)
    return ProfileResponse(
        id=user.id,
        username=user.username,
        display_name=profile.display_name,
        bio=profile.bio,
        avatar_url=profile.avatar_url,
        is_private=profile.is_private,
    )


@router.get("/{username}", openapi_extra=OPTIONAL_SECURITY)
async def read_profile(
    username: Username,
    viewer: OptionalUser,
    session: DatabaseSession,
    response: Response,
) -> ProfileResponse | PublicProfileResponse:
    profile = await get_profile(session, username, viewer.id if viewer else None)
    if profile is None:
        raise HTTPException(404, "Профиль не найден", headers=PRIVATE_HEADERS)
    response.headers.update(PRIVATE_HEADERS)
    return profile


@router.get("/{username}/ratings", openapi_extra=OPTIONAL_SECURITY)
async def read_user_ratings(
    username: Username,
    viewer: OptionalUser,
    session: DatabaseSession,
    response: Response,
    page: PageNumber = 1,
) -> UserRatingPage:
    ratings = await get_user_ratings(
        session, username, viewer.id if viewer else None, page=page
    )
    if ratings is None:
        raise HTTPException(404, "Раздел профиля не найден", headers=PRIVATE_HEADERS)
    response.headers.update(PRIVATE_HEADERS)
    return ratings


@router.get("/{username}/reviews", openapi_extra=OPTIONAL_SECURITY)
async def read_user_reviews(
    username: Username,
    viewer: OptionalUser,
    session: DatabaseSession,
    response: Response,
    page: PageNumber = 1,
) -> ReviewPage:
    reviews = await get_user_reviews(
        session, username, viewer.id if viewer else None, page=page
    )
    if reviews is None:
        raise HTTPException(404, "Раздел профиля не найден", headers=PRIVATE_HEADERS)
    response.headers.update(PRIVATE_HEADERS)
    return reviews
