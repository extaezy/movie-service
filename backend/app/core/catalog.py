from datetime import date, datetime, timedelta, timezone

TMDB_RATING_MIN_VOTES = 1000
TMDB_RATED_MAX_PAGES = 20
TMDB_RATING_PRIOR = 6
TMDB_RATING_PRIOR_VOTES = 2000
MOSCOW_TIMEZONE = timezone(timedelta(hours=3))


def catalog_today() -> date:
    return datetime.now(MOSCOW_TIMEZONE).date()


def tmdb_rating_score(average: float, vote_count: int) -> float:
    return (average * vote_count + TMDB_RATING_PRIOR * TMDB_RATING_PRIOR_VOTES) / (
        vote_count + TMDB_RATING_PRIOR_VOTES
    )
