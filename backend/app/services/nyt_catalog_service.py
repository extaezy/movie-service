import logging
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.exc import SQLAlchemyError

from app.db.database import async_session
from app.db.models import Movie
from app.repositories.critic_review_repository import InactiveCriticSourceError
from app.repositories.sync_state_repository import (
    acquire_nyt_sync_lease,
    release_nyt_sync_lease,
)
from app.services.nyt_import_service import import_nyt_reviews

logger = logging.getLogger(__name__)
NYT_CATALOG_SYNC_NAME = "nyt_catalog_reviews"


async def sync_next_nyt_movie() -> int:
    token = uuid4()
    async with async_session() as session:
        if not await acquire_nyt_sync_lease(session, token, NYT_CATALOG_SYNC_NAME):
            return 0
        try:
            movie_id = await session.scalar(
                select(Movie.id)
                .where(Movie.nyt_scanned.is_(False), Movie.release_date.is_not(None))
                .order_by(Movie.id)
                .limit(1)
            )
            await session.rollback()
            if movie_id is None:
                return 0
            result = await import_nyt_reviews(session, [movie_id])
            await session.execute(
                update(Movie).where(Movie.id == movie_id).values(nyt_scanned=True)
            )
            await session.commit()
            logger.info(
                "NYT archive scan completed: movie_id=%s, imported=%s",
                movie_id,
                result.imported,
            )
            return result.imported
        finally:
            await session.rollback()
            await release_nyt_sync_lease(session, token, NYT_CATALOG_SYNC_NAME)


async def run_nyt_catalog_sync() -> None:
    try:
        await sync_next_nyt_movie()
    except (
        HTTPException,
        InactiveCriticSourceError,
        SQLAlchemyError,
        OSError,
        RuntimeError,
        TimeoutError,
    ) as exc:
        reason = (
            str(exc.detail) if isinstance(exc, HTTPException) else type(exc).__name__
        )
        logger.warning("NYT archive scan failed (%s); film remains unscanned", reason)
