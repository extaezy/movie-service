import asyncio
from typing import Literal

from fastapi import HTTPException

from app.core.catalog import TMDB_RATED_MAX_PAGES, tmdb_rating_score
from app.integrations.tmdb import TMDBClient, TMDBMovie, TMDBSearchResult

SearchSort = Literal["popularity_desc", "rating_desc"]
SEARCH_PAGE_SIZE = 20
RATED_SEARCH_MIN_VOTES = 10
RATED_SEARCH_TIMEOUT = 15
rated_search_requests = asyncio.Semaphore(5)


def popularity_sort_key(movie: TMDBMovie) -> tuple[bool, float, int]:
    return (movie.popularity is None, -(movie.popularity or 0), movie.tmdb_id)


async def fetch_search_page(
    client: TMDBClient, query: str, page: int, year: int | None
) -> TMDBSearchResult:
    result = await client.search_movies(query, page, year=year)
    if result.page != page:
        raise HTTPException(502, "TMDB вернул некорректную страницу поиска")
    return result


async def load_rated_search_matches(
    client: TMDBClient, query: str, year: int | None
) -> list[TMDBMovie]:
    async def fetch_rated_page(page: int) -> TMDBSearchResult:
        async with rated_search_requests:
            return await fetch_search_page(client, query, page, year)

    try:
        async with asyncio.timeout(RATED_SEARCH_TIMEOUT):
            first = await fetch_rated_page(1)
            last_page = min(first.total_pages, TMDB_RATED_MAX_PAGES)
            remaining_pages = await asyncio.gather(
                *(fetch_rated_page(page) for page in range(2, last_page + 1)),
                return_exceptions=True,
            )
    except TimeoutError:
        raise HTTPException(
            502, "TMDB не успел загрузить поиск. Повторите запрос"
        ) from None

    matches = list(first.results)
    for result in remaining_pages:
        if isinstance(result, BaseException):
            raise result
        matches.extend(result.results)
    return matches[: TMDB_RATED_MAX_PAGES * SEARCH_PAGE_SIZE]


def rank_search_matches(matches: list[TMDBMovie]) -> list[TMDBMovie]:
    ranked: dict[int, tuple[tuple[float, int, int], TMDBMovie]] = {}
    for movie in matches:
        rating, votes = movie.vote_average, movie.vote_count
        if rating is not None and votes is not None and votes >= RATED_SEARCH_MIN_VOTES:
            score = tmdb_rating_score(rating, votes)
            ranked.setdefault(movie.tmdb_id, ((-score, -votes, movie.tmdb_id), movie))
    return [movie for _, movie in sorted(ranked.values(), key=lambda entry: entry[0])]


async def search_sorted_movie_page(
    client: TMDBClient,
    query: str,
    *,
    page: int,
    year: int | None,
    sort: SearchSort,
) -> TMDBSearchResult:
    if sort == "popularity_desc":
        result = await fetch_search_page(client, query, page, year)
        result.results.sort(key=popularity_sort_key)
        return result

    matches = await load_rated_search_matches(client, query, year)
    ranked = rank_search_matches(matches)
    offset = (page - 1) * SEARCH_PAGE_SIZE
    return TMDBSearchResult(
        page=page,
        total_results=len(ranked),
        total_pages=(len(ranked) + SEARCH_PAGE_SIZE - 1) // SEARCH_PAGE_SIZE,
        results=ranked[offset : offset + SEARCH_PAGE_SIZE],
    )
