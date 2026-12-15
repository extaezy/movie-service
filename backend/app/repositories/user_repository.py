from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Profile, User
from app.schemas.users import PublicProfileResponse, UserSearchPage

USER_SEARCH_PAGE_SIZE = 20


class UserAlreadyExistsError(Exception):
    pass


async def create_user(
    session: AsyncSession, username: str, email: str, hashed_password: str
) -> User:
    user = User(username=username, email=email, hashed_password=hashed_password)
    try:
        async with session.begin():
            session.add(user)
            await session.flush()
            session.add(Profile(user_id=user.id))
    except IntegrityError as exc:
        if getattr(exc.orig, "sqlstate", None) == "23505":
            raise UserAlreadyExistsError(
                "Имя пользователя или адрес электронной почты уже используется."
            ) from exc
        raise
    return user


async def get_user_by_email(session: AsyncSession, email: str) -> User | None:
    return await session.scalar(select(User).where(User.email == email))


async def get_user_by_username(session: AsyncSession, username: str) -> User | None:
    return await session.scalar(select(User).where(User.username == username))


async def get_user_by_id(session: AsyncSession, user_id: UUID) -> User | None:
    return await session.get(User, user_id)


async def search_users(
    session: AsyncSession, viewer_id: UUID, query: str, *, page: int
) -> UserSearchPage:
    filters = [User.id != viewer_id, User.username.icontains(query, autoescape=True)]
    count = (
        await session.scalar(select(func.count()).select_from(User).where(*filters))
        or 0
    )
    rows = await session.execute(
        select(User.username, Profile.avatar_url)
        .outerjoin(Profile, Profile.user_id == User.id)
        .where(*filters)
        .order_by(
            (func.lower(User.username) == query.lower()).desc(),
            User.username.istartswith(query, autoescape=True).desc(),
            func.lower(User.username),
            User.id,
        )
        .offset((page - 1) * USER_SEARCH_PAGE_SIZE)
        .limit(USER_SEARCH_PAGE_SIZE)
    )
    return UserSearchPage(
        page=page,
        page_size=USER_SEARCH_PAGE_SIZE,
        total_results=count,
        total_pages=(count + USER_SEARCH_PAGE_SIZE - 1) // USER_SEARCH_PAGE_SIZE,
        results=[PublicProfileResponse.model_validate(row) for row in rows.mappings()],
    )
