from collections.abc import Iterable

from sqlalchemy import Row

from app.integrations.nyt import (
    NYTArticle,
    article_film_tags,
    article_matches_movie,
    normalize_film_title,
)


def index_movie_titles(movies: Iterable[Row]) -> dict[str, dict[int, Row]]:
    index: dict[str, dict[int, Row]] = {}
    for movie in movies:
        if movie.release_date is None:
            continue
        for title in (movie.title, movie.original_title):
            if title:
                index.setdefault(normalize_film_title(title), {})[movie.id] = movie
    return index


def match_article_to_movie(
    article: NYTArticle, movie_index: dict[str, dict[int, Row]]
) -> Row | None:
    films = article_film_tags(article)
    if len(films) != 1:
        return None
    title, _ = next(iter(films))
    matches = [
        movie
        for movie in movie_index.get(title, {}).values()
        if article_matches_movie(article, {title}, movie.release_date.year)
    ]
    return matches[0] if len(matches) == 1 else None
