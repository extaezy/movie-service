import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { getApiErrorMessage } from '../../api/errors';
import { getMovieReviewsApi } from '../../api/movieDetail';
import type { Review } from '../../api/movieDetail';
import { ErrorState } from '../../components/ErrorState/ErrorState';
import { Spinner } from '../../components/Spinner/Spinner';
import styles from './Movie.module.css';

interface UserReviewListProps {
  movieId: string;
  currentUsername?: string;
}

interface LoadedReviews {
  page: number;
  totalPages: number;
  reviews: Review[];
}

export const UserReviewList = ({ movieId, currentUsername }: UserReviewListProps) => {
  const headingId = useId();
  const [loaded, setLoaded] = useState<LoadedReviews>({ page: 0, totalPages: 0, reviews: [] });
  const [request, setRequest] = useState({ page: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revealedSpoilers, setRevealedSpoilers] = useState<string[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    getMovieReviewsApi(movieId, request.page, signal)
      .then((data) => {
        if (signal.aborted) return;

        setLoaded((previous) => {
          const previousIds = new Set(previous.reviews.map((review) => review.id));
          const newReviews = data.reviews.filter((review) => !previousIds.has(review.id));
          return { ...data, reviews: [...previous.reviews, ...newReviews] };
        });
      })
      .catch((requestError) => {
        if (!signal.aborted) {
          setError(getApiErrorMessage(requestError, 'Не удалось загрузить рецензии.'));
        }
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [movieId, request]);

  const loadPage = (page: number) => {
    setLoading(true);
    setError('');
    setRequest({ page });
  };
  const { reviews } = loaded;

  return (
    <section className={styles.card} aria-labelledby={headingId} aria-busy={loading}>
      <h3 id={headingId} className={styles.cardTitle}>Рецензии пользователей</h3>
      {reviews.length > 0 && (
        <div className={styles.reviewsList}>
          {reviews.map((review) => (
            <div key={review.id} className={styles.reviewCard}>
              <div className={styles.reviewHeader}>
                <Link
                  to={`/profile/${encodeURIComponent(review.author.username)}`}
                  className={styles.authorName}
                >
                  {review.author.display_name || review.author.username}
                </Link>
                <time className={styles.reviewDate} dateTime={review.created_at}>
                  {new Date(review.created_at).toLocaleDateString()}
                </time>
              </div>
              {review.is_spoiler && review.author.username !== currentUsername && !revealedSpoilers.includes(review.id) ? (
                <button
                  type="button"
                  className={styles.revealSpoilerBtn}
                  onClick={() => setRevealedSpoilers((previous) => [...previous, review.id])}
                >
                  Показать рецензию со спойлером
                </button>
              ) : <p className={styles.reviewBody}>{review.text}</p>}
            </div>
          ))}
        </div>
      )}
      {reviews.length === 0 && !loading && !error && (
        <p className={styles.emptyText}>Пока нет рецензий от пользователей</p>
      )}
      {loading && (
        <div role="status" aria-label="Загрузка рецензий">
          <Spinner />
        </div>
      )}
      {error && <ErrorState message={error} onRetry={() => loadPage(request.page)} />}
      {loaded.page < loaded.totalPages && !error && (
        <button
          type="button"
          className={styles.actionBtn}
          disabled={loading}
          onClick={() => loadPage(loaded.page + 1)}
        >
          Показать ещё
        </button>
      )}
    </section>
  );
};
