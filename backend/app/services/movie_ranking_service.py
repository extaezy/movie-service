import asyncio
from datetime import date
from time import monotonic
from typing import Literal
from weakref import WeakValueDictionary

from fastapi import HTTPException

from app.core.catalog import (
    TMDB_RATED_MAX_PAGES,
    TMDB_RATING_MIN_VOTES,
    catalog_today,
    tmdb_rating_score,
)
from app.integrations.tmdb import TMDBClient, TMDBMovie, TMDBSearchResult

RANKING_PAGE_SIZE = 20
RANKING_CANDIDATE_PAGES = 15
RANKING_CACHE_SECONDS = 900
RANKING_CACHE_LIMIT = 32
RANKING_LOAD_TIMEOUT = 12
RankingKey = tuple[str, str, date, int | None, int | None]
RankingOrder = Literal["vote_average.desc", "vote_count.desc"]
ranking_cache: dict[RankingKey, tuple[float, tuple[TMDBMovie, ...]]] = {}
ranking_load_locks: WeakValueDictionary[RankingKey, asyncio.Lock] = WeakValueDictionary()
ranking_requests = asyncio.Semaphore(3)


def get_cached_ranking(key: RankingKey) -> tuple[TMDBMovie, ...] | None:
    entry = ranking_cache.get(key)
    if entry is None:
        return None
    expires_at, movies = entry
    if expires_at <= monotonic():
        del ranking_cache[key]
        return None
    return movies


async def load_ranked_movies(
    client: TMDBClient, *, tmdb_genre_id: int | None, year: int | None, today: date
) -> tuple[TMDBMovie, ...]:
    orders: tuple[RankingOrder, ...] = ("vote_average.desc", "vote_count.desc")

    async def fetch_page(order: RankingOrder, page: int) -> TMDBSearchResult:
        async with ranking_requests:
            result = await client.discover_movies(
                page=page,
                tmdb_genre_id=tmdb_genre_id,
                year=year,
                sort="rating_desc",
                ranking_order=order,
            )
        if result.page != page:
            raise HTTPException(502, "TMDB вернул некорректную страницу рейтинга")
        return result

    first_pages = await asyncio.gather(
        *(fetch_page(order, 1) for order in orders), return_exceptions=True
    )
    pages = []
    for result in first_pages:
        if isinstance(result, BaseException):
            raise result
        pages.append(result)
    remaining_pages = await asyncio.gather(
        *(
            fetch_page(order, page)
            for order, result in zip(orders, pages)
            for page in range(2, min(result.total_pages, RANKING_CANDIDATE_PAGES) + 1)
        ),
        return_exceptions=True,
    )
    for result in remaining_pages:
        if isinstance(result, BaseException):
            raise result
        pages.append(result)

    movies_by_id = {}
    for result in pages:
        for movie in result.results[:RANKING_PAGE_SIZE]:
            if (
                movie.release_date is not None
                and movie.release_date <= today
                and movie.vote_average is not None
                and movie.vote_count is not None
                and movie.vote_count >= TMDB_RATING_MIN_VOTES
            ):
                movies_by_id.setdefault(movie.tmdb_id, movie)
    return tuple(
        sorted(
            movies_by_id.values(),
            key=lambda movie: (
                -tmdb_rating_score(movie.vote_average, movie.vote_count),
                -movie.vote_count,
                movie.tmdb_id,
            ),
        )
    )


async def discover_ranked_movies(
    client: TMDBClient,
    *,
    page: int,
    tmdb_genre_id: int | None,
    year: int | None,
    russian_titles_only: bool = False,
) -> TMDBSearchResult:
    today = catalog_today()
    key = (str(client.client.base_url), client.language, today, tmdb_genre_id, year)
    movies = get_cached_ranking(key)
    if movies is None:
        ranking_lock = ranking_load_locks.setdefault(key, asyncio.Lock())
        try:
            async with asyncio.timeout(RANKING_LOAD_TIMEOUT):
                async with ranking_lock:
                    movies = get_cached_ranking(key)
                    if movies is None:
                        movies = await load_ranked_movies(
                            client, tmdb_genre_id=tmdb_genre_id, year=year, today=today
                        )
                        ranking_cache[key] = (
                            monotonic() + RANKING_CACHE_SECONDS,
                            movies,
                        )
                        while len(ranking_cache) > RANKING_CACHE_LIMIT:
                            del ranking_cache[next(iter(ranking_cache))]
        except TimeoutError:
            raise HTTPException(
                502, "TMDB не успел загрузить рейтинг. Повторите запрос"
            ) from None
    if russian_titles_only:
        movies = tuple(movie for movie in movies if movie.has_russian_title())
    movies = movies[: RANKING_PAGE_SIZE * TMDB_RATED_MAX_PAGES]
    offset = (page - 1) * RANKING_PAGE_SIZE
    return TMDBSearchResult(
        page=page,
        total_results=len(movies),
        total_pages=(len(movies) + RANKING_PAGE_SIZE - 1) // RANKING_PAGE_SIZE,
        results=list(movies[offset : offset + RANKING_PAGE_SIZE]),
    )
