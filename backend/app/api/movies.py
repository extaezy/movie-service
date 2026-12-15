from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Response
from pydantic import StringConstraints
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import get_current_user
from app.core.search import MAX_SEARCH_QUERY_LENGTH
from app.db.database import get_db
from app.db.models import Movie, User
from app.integrations.tmdb import (
    TMDB_MAX_PAGE,
    TMDBDiscoverSort,
    TMDBSearchResult,
    open_tmdb_client,
)
from app.repositories.movie_repository import (
    get_movie_by_id,
    get_movie_by_tmdb_id,
    list_genres,
    list_movies,
    save_movie,
)
from app.repositories.rating_repository import (
    delete_rating,
    get_rating_score,
    upsert_rating,
)
from app.schemas.movies import (
    GenreResponse,
    MovieDetailResponse,
    MoviePage,
    MovieSort,
    SimilarMoviesResponse,
)
from app.schemas.ratings import PersonalRatingResponse, RatingResponse, RatingUpdate
from app.services.movie_ranking_service import discover_ranked_movies
from app.services.movie_search_service import SearchSort, search_sorted_movie_page
from app.services.similar_movie_service import get_similar_movies

router = APIRouter(prefix="/movies", tags=["movies"])
MovieId = Annotated[int, Path(ge=1, le=2147483647)]
DatabaseSession = Annotated[AsyncSession, Depends(get_db)]
CurrentUser = Annotated[User, Depends(get_current_user)]
MovieSearchQuery = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=MAX_SEARCH_QUERY_LENGTH
    ),
]


@router.get("", response_model=MoviePage)
async def get_catalog(
    session: DatabaseSession,
    page: Annotated[int, Query(ge=1, le=2147483647)] = 1,
    genre_id: Annotated[int | None, Query(ge=1, le=2147483647)] = None,
    year: Annotated[int | None, Query(ge=1, le=9999)] = None,
    sort: MovieSort = "release_date_desc",
    q: Annotated[
        str,
        StringConstraints(strip_whitespace=True, max_length=MAX_SEARCH_QUERY_LENGTH),
        Query(),
    ] = "",
) -> MoviePage:
    return await list_movies(
        session, page=page, genre_id=genre_id, year=year, sort=sort, q=q
    )


@router.get("/genres", response_model=list[GenreResponse])
async def get_catalog_genres(session: DatabaseSession) -> list[GenreResponse]:
    return await list_genres(session)


@router.get("/discover", response_model=TMDBSearchResult, response_model_by_alias=False)
async def discover_movies(
    page: Annotated[int, Query(ge=1, le=TMDB_MAX_PAGE)] = 1,
    tmdb_genre_id: Annotated[int | None, Query(ge=1, le=2147483647)] = None,
    year: Annotated[int | None, Query(ge=1, le=9999)] = None,
    sort: TMDBDiscoverSort = "popularity_desc",
    russian_titles_only: bool = False,
) -> TMDBSearchResult:
    filter_russian_titles = russian_titles_only and sort != "popularity_desc"
    language = "ru-RU" if filter_russian_titles else None
    async with open_tmdb_client(language=language) as client:
        if sort == "rating_desc":
            return await discover_ranked_movies(
                client,
                page=page,
                tmdb_genre_id=tmdb_genre_id,
                year=year,
                russian_titles_only=filter_russian_titles,
            )
        result = await client.discover_movies(
            page=page, tmdb_genre_id=tmdb_genre_id, year=year, sort=sort
        )
        if filter_russian_titles:
            result.results = [
                movie for movie in result.results if movie.has_russian_title()
            ]
        return result


@router.get("/search", response_model=TMDBSearchResult, response_model_by_alias=False)
async def search_movies(
    q: Annotated[MovieSearchQuery, Query()],
    page: Annotated[int, Query(ge=1, le=TMDB_MAX_PAGE)] = 1,
    year: Annotated[int | None, Query(ge=1, le=9999)] = None,
    sort: SearchSort | None = None,
    tmdb_genre_id: Annotated[int | None, Query(ge=1, le=2147483647)] = None,
):
    if tmdb_genre_id is not None:
        raise HTTPException(422, "Жанр недоступен при поиске по названию")
    async with open_tmdb_client() as client:
        if sort is not None:
            return await search_sorted_movie_page(
                client, q, page=page, year=year, sort=sort
            )
        return await client.search_movies(q, page, year=year)


@router.get("/tmdb/{tmdb_id}", response_model=MovieDetailResponse)
async def open_movie(tmdb_id: MovieId, session: DatabaseSession):
    async with session.begin():
        existing = await get_movie_by_tmdb_id(session, tmdb_id)
    if existing is not None:
        return existing
    async with open_tmdb_client() as client:
        details = await client.get_movie(tmdb_id)
    async with session.begin():
        return await save_movie(session, details)


@router.get("/{movie_id}", response_model=MovieDetailResponse)
async def get_movie(movie_id: MovieId, session: DatabaseSession):
    movie = await get_movie_by_id(session, movie_id)
    if movie is None:
        raise HTTPException(404, "Фильм не найден")
    return movie


@router.get(
    "/{movie_id}/similar",
    response_model=SimilarMoviesResponse,
    response_model_by_alias=False,
)
async def similar_movies(
    movie_id: MovieId, session: DatabaseSession, response: Response
) -> SimilarMoviesResponse:
    movie = await session.get(Movie, movie_id)
    if movie is None:
        raise HTTPException(404, "Фильм не найден")
    tmdb_id = movie.tmdb_id
    await session.rollback()
    async with open_tmdb_client() as client:
        recommendations = await get_similar_movies(client, tmdb_id)
    response.headers["Cache-Control"] = "no-store"
    return recommendations


@router.get("/{movie_id}/rating", response_model=PersonalRatingResponse)
async def get_movie_rating(
    movie_id: MovieId, user: CurrentUser, session: DatabaseSession, response: Response
) -> PersonalRatingResponse:
    headers = {"Cache-Control": "no-store"}
    if await session.get(Movie, movie_id) is None:
        raise HTTPException(404, "Фильм не найден", headers=headers)
    score = await get_rating_score(session, user.id, movie_id)
    response.headers.update(headers)
    return PersonalRatingResponse(movie_id=movie_id, score=score)


@router.put("/{movie_id}/rating", response_model=RatingResponse)
async def put_movie_rating(
    movie_id: MovieId,
    rating: RatingUpdate,
    user: CurrentUser,
    session: DatabaseSession,
) -> RatingResponse:
    if (
        await session.get(
            Movie, movie_id, with_for_update={"read": True, "key_share": True}
        )
        is None
    ):
        raise HTTPException(404, "Фильм не найден")
    await upsert_rating(session, user.id, movie_id, rating.score)
    await session.commit()
    return RatingResponse(movie_id=movie_id, score=rating.score)


@router.delete("/{movie_id}/rating", status_code=204)
async def delete_movie_rating(
    movie_id: MovieId, user: CurrentUser, session: DatabaseSession
) -> Response:
    if await session.get(Movie, movie_id) is None:
        raise HTTPException(404, "Фильм не найден")
    await delete_rating(session, user.id, movie_id)
    await session.commit()
    return Response(status_code=204)
