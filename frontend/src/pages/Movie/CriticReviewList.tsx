import { useEffect, useState } from 'react';
import { getCriticReviewsApi } from '../../api/criticReviews';
import { getApiErrorMessage } from '../../api/errors';
import type { CriticReview } from '../../api/movieDetail';
import { ErrorState } from '../../components/ErrorState/ErrorState';
import { Spinner } from '../../components/Spinner/Spinner';
import styles from './Movie.module.css';

interface CriticReviewListProps {
  movieId: string;
  demoReviews?: CriticReview[];
}

const dateFormat = new Intl.DateTimeFormat('ru-RU');

export function CriticReviewList({ movieId, demoReviews }: CriticReviewListProps) {
  const isDemo = demoReviews !== undefined;
  const [request, setRequest] = useState({ page: 1, language: '' });
  const [loaded, setLoaded] = useState<Awaited<ReturnType<typeof getCriticReviewsApi>> | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isDemo) return;
    const controller = new AbortController();
    const { signal } = controller;
    getCriticReviewsApi(movieId, request.page, request.language, signal).then(
      (data) => { if (!signal.aborted) setLoaded(data); },
      (err: unknown) => {
        if (!signal.aborted) setError(getApiErrorMessage(err, 'Не удалось загрузить рецензии критиков.'));
      },
    );
    return () => controller.abort();
  }, [isDemo, movieId, request]);

  const load = (page: number, language: string) => {
    setLoaded(null);
    setError('');
    setRequest({ page, language });
  };

  const reviews = demoReviews ?? loaded?.results ?? [];
  const loading = !isDemo && loaded === null && !error;

  return (
    <section className={styles.card} aria-busy={loading}>
      <h3 className={styles.cardTitle}>Рецензии критиков</h3>
      {!isDemo && (
        <label className={styles.criticLanguage}>
          Язык
          <select value={request.language} onChange={(event) => load(1, event.target.value)}>
            <option value="">Все языки</option>
            <option value="ru">Русский</option>
            <option value="en">Английский</option>
          </select>
        </label>
      )}
      {loading && <div role="status" aria-label="Загрузка рецензий критиков"><Spinner /></div>}
      {error && <ErrorState message={error} onRetry={() => load(request.page, request.language)} />}
      {!loading && !error && reviews.length === 0 && (
        <p className={styles.emptyText}>Пока нет рецензий критиков</p>
      )}
      {reviews.length > 0 && (
        <div className={styles.reviewsList}>
          {reviews.map((review) => {
            const publication = 'external_url' in review ? review : null;
            const source = typeof review.source === 'string' ? review.source : review.source.name;
            const critic = typeof review.critic === 'string' ? review.critic : review.critic?.name;
            const url = 'external_url' in review ? review.external_url : review.url;
            return (
              <article key={review.id} className={styles.criticCard}>
                <div className={styles.criticHeader}>
                  <span className={styles.sourceName}>{source}</span>
                  {critic && <span className={styles.criticName}>{critic}</span>}
                </div>
                {publication?.title && <h4 className={styles.criticTitle}>{publication.title}</h4>}
                {publication && (
                  <div className={styles.criticMetadata}>
                    <span>{publication.language.toUpperCase()}</span>
                    {publication.published_at && (
                      <time dateTime={publication.published_at}>
                        {dateFormat.format(new Date(publication.published_at))}
                      </time>
                    )}
                  </div>
                )}
                <p className={styles.reviewBody}>{review.excerpt}</p>
                {url && /^https?:\/\//i.test(url) && (
                  <a className={styles.readMoreLink} href={url} target="_blank" rel="noopener noreferrer">
                    Читать оригинал
                  </a>
                )}
              </article>
            );
          })}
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
