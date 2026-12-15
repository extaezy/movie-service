import { useEffect, useState } from 'react';
import { getCriticReviewsApi } from '../../api/criticReviews';
import { getApiErrorMessage } from '../../api/errors';
import { ErrorState } from '../../components/ErrorState/ErrorState';
import { Spinner } from '../../components/Spinner/Spinner';
import styles from './Movie.module.css';

interface CriticReviewListProps {
  movieId: string;
}

const dateFormat = new Intl.DateTimeFormat('ru-RU');

export function CriticReviewList({ movieId }: CriticReviewListProps) {
  const [request, setRequest] = useState({ page: 1, language: '' });
  const [loaded, setLoaded] = useState<Awaited<ReturnType<typeof getCriticReviewsApi>> | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    getCriticReviewsApi(movieId, request.page, request.language, signal).then(
      (data) => { if (!signal.aborted) setLoaded(data); },
      (err: unknown) => {
        if (!signal.aborted) setError(getApiErrorMessage(err, 'Не удалось загрузить рецензии критиков.'));
      },
    );
    return () => controller.abort();
  }, [movieId, request]);

  const load = (page: number, language: string) => {
    setLoaded(null);
    setError('');
    setRequest({ page, language });
  };

  const reviews = loaded?.results ?? [];
  const loading = loaded === null && !error;

  return (
    <section className={styles.card} aria-busy={loading}>
      <h3 className={styles.cardTitle}>Рецензии критиков</h3>
      <label className={styles.criticLanguage}>
        Язык
        <select value={request.language} onChange={(event) => load(1, event.target.value)} autoComplete="off">
          <option value="">Все языки</option>
          <option value="ru">Русский</option>
          <option value="en">Английский</option>
        </select>
      </label>
      {loading && <div role="status" aria-label="Загрузка рецензий критиков"><Spinner /></div>}
      {error && <ErrorState message={error} onRetry={() => load(request.page, request.language)} />}
      {!loading && !error && reviews.length === 0 && (
        <p className={styles.emptyText}>Пока нет рецензий критиков</p>
      )}
      {reviews.length > 0 && (
        <div className={styles.reviewsList}>
          {reviews.map((review) => (
            <article key={review.id} className={styles.criticCard}>
              <div className={styles.criticHeader}>
                <span className={styles.sourceName}>{review.source.name}</span>
                {review.critic?.name && <span className={styles.criticName}>{review.critic.name}</span>}
              </div>
              {review.title && <h4 className={styles.criticTitle}>{review.title}</h4>}
              <div className={styles.criticMetadata}>
                <span>{review.language.toUpperCase()}</span>
                {review.published_at && (
                  <time dateTime={review.published_at}>
                    {dateFormat.format(new Date(review.published_at))}
                  </time>
                )}
              </div>
              <p className={styles.reviewBody}>{review.excerpt}</p>
              {/^https?:\/\//i.test(review.external_url) && (
                <a className={styles.readMoreLink} href={review.external_url} target="_blank" rel="noopener noreferrer">
                  Читать оригинал
                </a>
              )}
            </article>
          ))}
        </div>
      )}
      {loaded && (request.page > 1 || loaded.total_pages > 1) && (
        <nav className={styles.criticPagination} aria-label="Страницы рецензий критиков">
          <button type="button" className={styles.actionBtn} disabled={request.page === 1}
            onClick={() => load(request.page - 1, request.language)}>Назад</button>
          <span>Страница {request.page}</span>
          <button type="button" className={styles.actionBtn} disabled={request.page >= loaded.total_pages}
            onClick={() => load(request.page + 1, request.language)}>Далее</button>
        </nav>
      )}
    </section>
  );
}
