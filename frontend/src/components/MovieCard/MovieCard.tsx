import React from 'react';
import { Link } from 'react-router-dom';
import type { Movie } from '../../types';
import styles from './MovieCard.module.css';

interface MovieCardProps {
  movie: Pick<Movie, 'id' | 'title' | 'poster_url' | 'is_favorite' | 'is_watchlist' | 'rating' | 'trailer_url'> & { year?: number; genres?: string[] };
  to: string;
  actionsDisabled?: boolean;
  onToggleFavorite?: (id: string, event: React.MouseEvent) => void;
  onAddToWatchlist?: (id: string) => void;
}

export const MovieCard: React.FC<MovieCardProps> = ({
  movie, to, actionsDisabled, onToggleFavorite, onAddToWatchlist,
}) => {
  const watchlistLabel = movie.is_watchlist ? 'Удалить из списка' : 'Добавить в список';
  const favoriteLabel = movie.is_favorite ? 'Удалить из избранного' : 'Добавить в избранное';

  return (
    <article className={styles.card}>
      <div className={styles.posterWrapper}>
        <Link to={to} className={styles.posterLink} aria-label={movie.title}>
          {movie.poster_url && (
            <img
              key={movie.poster_url}
              src={movie.poster_url}
              alt=""
              className={styles.poster}
              loading="lazy"
              onError={(event) => { event.currentTarget.hidden = true; }}
            />
          )}
        </Link>

        {/* Закладка-лента IMDb в левом верхнем углу */}
        {onAddToWatchlist && (
          <button
            type="button"
            className={`${styles.ribbonBookmark} ${movie.is_watchlist ? styles.ribbonActive : ''}`}
            onClick={() => onAddToWatchlist(movie.id)}
            aria-label={watchlistLabel}
            aria-pressed={Boolean(movie.is_watchlist)}
            disabled={actionsDisabled}
          >
            <svg viewBox="0 0 24 34" className={styles.ribbonSvg} aria-hidden="true">
              <path d="M0 0 H24 V34 L12 26 L0 34 Z" />
            </svg>
            <span className={styles.ribbonIcon} aria-hidden="true">{movie.is_watchlist ? '✓' : '+'}</span>
          </button>
        )}
      </div>

      <div className={styles.body}>
        {(movie.rating != null || onToggleFavorite || movie.is_favorite) && (
          <div className={styles.ratingRow}>
            {movie.rating != null && (
              <span className={styles.imdbRating}>
                <span className={styles.goldStar} aria-hidden="true">★</span> {movie.rating.toFixed(1)}
              </span>
            )}
            {onToggleFavorite ? (
              <button
                type="button"
                className={`${styles.rateStarBtn} ${movie.is_favorite ? styles.rateStarActive : ''}`}
                onClick={(event) => onToggleFavorite(movie.id, event)}
                aria-label={favoriteLabel}
                aria-pressed={Boolean(movie.is_favorite)}
                disabled={actionsDisabled}
              >
                {movie.is_favorite ? '★' : '☆'}
              </button>
            ) : movie.is_favorite && <span className={styles.goldStar} title="В избранном">★</span>}
          </div>
        )}
        <Link to={to} className={styles.title} title={movie.title}>{movie.title}</Link>
        {movie.year !== undefined && <span className={styles.year}>{movie.year}</span>}
        {movie.genres !== undefined && <div className={styles.genres}>
          {movie.genres.length ? movie.genres.map((genre) => <span key={genre}>{genre}</span>) : <span>Жанры не указаны</span>}
        </div>}
        {onAddToWatchlist && (
          <button
            type="button"
            className={`${styles.primaryPillBtn} ${movie.is_watchlist ? styles.primaryPillBtnAdded : ''}`}
            onClick={() => onAddToWatchlist(movie.id)}
            aria-pressed={Boolean(movie.is_watchlist)}
            disabled={actionsDisabled}
          >
            {movie.is_watchlist ? '✓ В списке' : '+ В список'}
          </button>
        )}
        <div className={styles.footerActions}>
          {movie.trailer_url && /^https?:\/\//i.test(movie.trailer_url) && (
            <a href={movie.trailer_url} className={styles.trailerBtn} target="_blank" rel="noreferrer">▶ Трейлер</a>
          )}
          <Link to={to} className={styles.infoBtn} aria-label={`Подробнее о фильме «${movie.title}»`}>i</Link>
        </div>
      </div>
    </article>
  );
};
