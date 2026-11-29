import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { isAxiosError } from 'axios';
import { Link } from 'react-router-dom';
import { createCriticReviewApi, deleteCriticReviewApi, getAdminCriticReviewsApi, importNytCriticReviewsApi } from '../../api/criticReviews';
import type { CriticReviewResponse, NytCriticReviewImport } from '../../api/criticReviews';
import { getApiErrorMessage } from '../../api/errors';
import { EmptyState } from '../../components/EmptyState/EmptyState';
import { ErrorState } from '../../components/ErrorState/ErrorState';
import { Spinner } from '../../components/Spinner/Spinner';
import { useAuth } from '../../context/AuthContext';
import styles from './Admin.module.css';

const maximumMovieId = 2147483647;
const accessError = 'Требуются права администратора.';

function AdminReviews({ token }: { token: string }) {
  const [query, setQuery] = useState<{ page: number; movieId?: number }>({ page: 1 });
  const [reviews, setReviews] = useState<Awaited<ReturnType<typeof getAdminCriticReviewsApi>> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [authorized, setAuthorized] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [pendingAction, setPendingAction] = useState<'create' | 'delete' | 'import' | null>(null);
  const pending = pendingAction !== null;
  const [formError, setFormError] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [importError, setImportError] = useState('');
  const [importResult, setImportResult] = useState<NytCriticReviewImport | null>(null);
  const [status, setStatus] = useState('');
  const mutation = useRef<AbortController | null>(null);

  useEffect(() => () => mutation.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    getAdminCriticReviewsApi(query.page, query.movieId, token, signal).then(
      (data) => {
        if (signal.aborted) return;
        const lastPage = Math.max(1, data.total_pages);
        if (query.page > lastPage) {
          setQuery({ ...query, page: lastPage });
          return;
        }
        setReviews(data);
        setAuthorized(true);
        setLoading(false);
      },
      (err: unknown) => {
        if (signal.aborted) return;
        if (isAxiosError(err) && err.response?.status === 403) setForbidden(true);
        else setError(getApiErrorMessage(err, 'Не удалось загрузить рецензии.'));
        setLoading(false);
      },
    );
    return () => controller.abort();
  }, [query, token]);

  const load = (page: number, movieId = query.movieId) => {
    setError('');
    setDeleteError('');
    setLoading(true);
    setQuery({ page, movieId });
  };

  const runMutation = async (
    type: NonNullable<typeof pendingAction>,
    action: (signal: AbortSignal) => Promise<void>,
    onError: (error: unknown) => void,
  ) => {
    if (mutation.current) return;
    const controller = new AbortController();
    mutation.current = controller;
    setPendingAction(type);
    setStatus('');
    try {
      await action(controller.signal);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (isAxiosError(err) && err.response?.status === 403) setForbidden(true);
      else onError(err);
    } finally {
      mutation.current = null;
      if (!controller.signal.aborted) setPendingAction(null);
    }
  };

  const createReview = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const read = (name: string) => String(fields.get(name) ?? '').trim();
    const date = read('published_at');
    const sourceName = read('source_name');
    const excerpt = read('excerpt');

    if (!sourceName || !excerpt) {
      setFormError('Заполните источник и выдержку.');
      return;
    }

    setFormError('');
    void runMutation('create', async (signal) => {
      const review = await createCriticReviewApi({
        movie_id: Number(read('movie_id')),
        source_name: sourceName,
        critic_name: read('critic_name') || undefined,
        language: read('language'),
        external_url: read('external_url'),
        title: read('title') || undefined,
        excerpt,
        published_at: date ? new Date(date).toISOString() : undefined,
      }, token, signal);
      if (signal.aborted) return;
      form.reset();
      setStatus(`Рецензия №${review.id} добавлена.`);
      load(1);
    }, (err) => setFormError(getApiErrorMessage(err, 'Не удалось добавить рецензию.')));
  };

  const removeReview = (review: CriticReviewResponse) => {
    if (mutation.current || !window.confirm(`Удалить рецензию №${review.id}?`)) return;

    setDeleteError('');
    void runMutation('delete', async (signal) => {
      await deleteCriticReviewApi(review.id, token, signal);
      if (signal.aborted) return;
      setStatus(`Рецензия №${review.id} удалена.`);
      load(query.page);
    }, (err) => setDeleteError(getApiErrorMessage(err, 'Не удалось удалить рецензию.')));
  };

  const importReviews = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (mutation.current) return;
    setImportError('');
    setImportResult(null);
    const rawIds = String(new FormData(event.currentTarget).get('nyt_movie_ids') ?? '').trim().split(/[,\s]+/);
    const movieIds = rawIds.map(Number);
    if (
      rawIds.length > 5
      || rawIds.some((id) => !/^\d+$/.test(id))
      || movieIds.some((id) => id < 1 || id > maximumMovieId)
      || new Set(movieIds).size !== movieIds.length
    ) {
      setImportError('Введите от 1 до 5 разных целых ID фильмов от 1 до 2147483647.');
      return;
    }

    void runMutation('import', async (signal) => {
      const result = await importNytCriticReviewsApi(movieIds, token, signal);
      if (signal.aborted) return;
      setImportResult(result);
      load(1);
    }, (err) => {
      if (isAxiosError<{ detail?: string }>(err)) {
        if (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT') {
          setImportError('Сервер долго не отвечает. Проверьте список рецензий перед повторным импортом.');
          return;
        }
        const statusCode = err.response?.status;
        const detail = err.response?.data?.detail;
        if ((statusCode === 502 || statusCode === 503) && typeof detail === 'string' && detail) {
          setImportError(detail);
          return;
        }
      }
      setImportError(getApiErrorMessage(err, 'Не удалось импортировать рецензии NYT.'));
    });
  };

  const filter = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const movieId = new FormData(event.currentTarget).get('movie_filter');
    setError('');
    setDeleteError('');
    setLoading(true);
    setQuery({ page: 1, movieId: movieId ? Number(movieId) : undefined });
  };

  if (forbidden) return <ErrorState message={accessError} />;
  if (!authorized && loading) return <Spinner />;
  if (!authorized) return <ErrorState message={error} onRetry={() => load(1)} />;

  return (
    <div className={styles.container}>
      <h1>Администрирование рецензий критиков</h1>
      {status && <p className={styles.status} role="status">{status}</p>}
      <section className={`${styles.panel} ${styles.importPanel}`}>
        <h2>Архивный импорт NYT</h2>
        <form className={styles.filter} onSubmit={importReviews}>
          <label>
            ID фильмов
            <input name="nyt_movie_ids" type="text" required disabled={pending} aria-describedby="nyt-import-hint" />
            <small id="nyt-import-hint">До пяти внутренних ID через запятую или пробел.</small>
          </label>
          <button className={styles.primary} type="submit" disabled={pending}>
            {pendingAction === 'import' ? 'Импортируем…' : 'Импортировать из NYT'}
          </button>
        </form>
        {pendingAction === 'import' && <p role="status">Импорт может занять около минуты.</p>}
        {importError && <p className={styles.error} role="alert">{importError}</p>}
        {importResult && (
          <>
            <p className={styles.status} role="status">Импорт завершён. Добавлено рецензий: {importResult.imported}.</p>
            <ul className={styles.importResults}>
              {importResult.results.map((result) => (
                <li key={result.movie_id}>
                  <Link to={`/movies/${result.movie_id}`}>Фильм №{result.movie_id}</Link>
                  <span>
                    Найдено: {result.fetched} · Добавлено: {result.imported} ·
                    Уже в базе: {result.skipped_existing} · Без совпадения: {result.skipped_unmatched}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      <div className={styles.columns}>
        <section className={styles.panel}>
          <h2>Добавить рецензию</h2>
          <form onSubmit={createReview}>
            <fieldset disabled={pending} className={styles.fields}>
              <label>
                ID фильма
                <input name="movie_id" type="number" min="1" max={maximumMovieId} required aria-describedby="admin-movie-id-hint" />
                <small id="admin-movie-id-hint">Число в адресе карточки /movies/…</small>
              </label>
              <label>Источник<input name="source_name" required /></label>
              <label>
                Язык
                <input name="language" defaultValue="ru" pattern="[a-z]{2}" size={4} maxLength={2} required aria-describedby="admin-language-hint" />
                <small id="admin-language-hint">Двухбуквенный код, например ru или en</small>
              </label>
              <label>Ссылка на публикацию<input name="external_url" type="url" maxLength={2083} required /></label>
              <label>Выдержка<textarea name="excerpt" rows={4} required /></label>
              <label>Автор (необязательно)<input name="critic_name" /></label>
              <label>Заголовок (необязательно)<input name="title" /></label>
              <label>Дата публикации (местное время, необязательно)<input name="published_at" type="datetime-local" /></label>
              <button className={styles.primary} type="submit">Добавить</button>
            </fieldset>
            {formError && <p className={styles.error} role="alert">{formError}</p>}
          </form>
        </section>

        <section className={styles.panel} aria-busy={loading || pending}>
          <h2>Рецензии</h2>
          <form className={styles.filter} onSubmit={filter}>
            <label>Фильтр по ID фильма<input name="movie_filter" type="number" min="1" max={maximumMovieId} disabled={pending} /></label>
            <button type="submit" disabled={pending}>Применить</button>
          </form>
          {deleteError && <p className={styles.error} role="alert">{deleteError}</p>}
          {loading ? <Spinner /> : error ? (
            <ErrorState message={error} onRetry={() => load(query.page)} />
          ) : reviews?.results.length ? (
            <ul className={styles.list}>
              {reviews.results.map((review) => (
                <li className={styles.review} key={review.id}>
                  <div>
                    <h3>{review.title ?? `Рецензия №${review.id}`}</h3>
                    <p className={styles.details}>
                      {review.source.name}{review.critic && ` · ${review.critic.name}`} · {review.language.toUpperCase()}
                    </p>
                    <p className={styles.excerpt}>{review.excerpt}</p>
                    <Link to={`/movies/${review.movie_id}`}>Фильм №{review.movie_id}</Link>
                  </div>
                  <button type="button" className={styles.danger} onClick={() => removeReview(review)} disabled={pending}>Удалить</button>
                </li>
              ))}
            </ul>
          ) : <EmptyState message="Рецензий нет." />}
          {!loading && !error && reviews && reviews.total_pages > 1 && (
            <nav className={styles.pagination} aria-label="Страницы рецензий">
              <button type="button" disabled={pending || query.page === 1} onClick={() => load(query.page - 1)}>Назад</button>
              <span>{query.page} из {reviews.total_pages}</span>
              <button type="button" disabled={pending || query.page >= reviews.total_pages} onClick={() => load(query.page + 1)}>Далее</button>
            </nav>
          )}
        </section>
      </div>
    </div>
  );
}

export function Admin() {
  const { accessToken } = useAuth();
  if (!accessToken) return <ErrorState message="Войдите, чтобы открыть страницу администрирования." />;
  return <AdminReviews key={accessToken} token={accessToken} />;
}
