import json

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Movie
from app.integrations.nyt import (
    NYTArticle,
    open_nyt_client,
)
from app.repositories.critic_review_repository import (
    InactiveCriticSourceError,
    get_or_create_nyt_source,
    save_nyt_review,
)
from app.schemas.critic_reviews import (
    CriticReviewImportResponse,
    CriticReviewImportResult,
)
from app.services.nyt_movie_matching import index_movie_titles, match_article_to_movie


async def import_nyt_reviews(
    session: AsyncSession, movie_ids: list[int]
) -> CriticReviewImportResponse:
    catalog_rows = (
        await session.execute(
            select(
                Movie.id, Movie.title, Movie.original_title, Movie.release_date
            ).order_by(Movie.id)
        )
    ).all()
    rows = [movie for movie in catalog_rows if movie.id in movie_ids]
    if len(rows) != len(movie_ids):
        raise HTTPException(404, "Фильм не найден")
    movies = {row.id: row for row in rows}
    movie_index = index_movie_titles(catalog_rows)
    await session.rollback()
    results = []
    candidates: dict[int, list[NYTArticle]] = {}
    async with open_nyt_client() as client:
        for movie_id in movie_ids:
            movie = movies[movie_id]
            result = CriticReviewImportResult(movie_id=movie_id)
            results.append(result)
            if movie.release_date is None:
                continue
            candidates[movie_id] = []
            seen = set()
            previous_page_size = 0
            for year, page in ((movie.release_date.year, 0), (None, 0), (None, 1)):
                if page > 0 and previous_page_size < 10:
                    break
                documents = await client.search_reviews(
                    movie.original_title or movie.title, year=year, page=page
                )
                previous_page_size = len(documents)
                for document in documents:
                    external_id = (
                        document.get("_id") if isinstance(document, dict) else None
                    )
                    identity = (
                        f"id:{external_id}"
                        if isinstance(external_id, str)
                        else json.dumps(document, sort_keys=True)
                    )
                    if identity in seen:
                        continue
                    seen.add(identity)
                    result.fetched += 1
                    try:
                        article = NYTArticle.model_validate(document)
                    except ValidationError:
                        result.skipped_unmatched += 1
                        continue
                    match = match_article_to_movie(article, movie_index)
                    if match is not None and match.id == movie_id:
                        candidates[movie_id].append(article)
                    else:
                        result.skipped_unmatched += 1
                if candidates[movie_id]:
                    break
    if not any(candidates.values()):
        return CriticReviewImportResponse(imported=0, results=results)
    try:
        current_rows = (
            await session.execute(
                select(Movie.id, Movie.title, Movie.original_title, Movie.release_date)
                .where(Movie.id.in_(movie_ids))
                .order_by(Movie.id)
                .with_for_update(read=True)
            )
        ).all()
        if current_rows != rows:
            raise HTTPException(409, "Данные фильма изменились. Повторите импорт")
        current_catalog = (
            await session.execute(
                select(Movie.id, Movie.title, Movie.original_title, Movie.release_date)
            )
        ).all()
        current_index = index_movie_titles(current_catalog)
        for movie_id, articles in candidates.items():
            for article in articles:
                match = match_article_to_movie(article, current_index)
                if match is None or match.id != movie_id:
                    raise HTTPException(
                        409, "Сопоставление фильма изменилось. Повторите импорт"
                    )
        source = await get_or_create_nyt_source(session)
        for result in results:
            for article in candidates.get(result.movie_id, []):
                if await save_nyt_review(session, result.movie_id, source, article):
                    result.imported += 1
                else:
                    result.skipped_existing += 1
        await session.commit()
    except InactiveCriticSourceError as exc:
        await session.rollback()
        raise HTTPException(409, str(exc)) from exc
    except Exception:
        await session.rollback()
        raise
    return CriticReviewImportResponse(
        imported=sum(result.imported for result in results), results=results
    )
