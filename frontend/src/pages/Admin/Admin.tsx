import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { isAxiosError } from 'axios';
import { Link } from 'react-router-dom';
import { createCriticReviewApi, deleteCriticReviewApi, getAdminCriticReviewsApi } from '../../api/criticReviews';
import type { CriticReviewResponse } from '../../api/criticReviews';
import { getApiErrorMessage } from '../../api/errors';
import { EmptyState } from '../../components/EmptyState/EmptyState';
import { ErrorState } from '../../components/ErrorState/ErrorState';
import { Spinner } from '../../components/Spinner/Spinner';
import { useAuth } from '../../context/AuthContext';
import styles from './Admin.module.css';
import { MoviePicker } from './MoviePicker';
import type { SelectedMovie } from './MoviePicker';

const accessError = 'Требуются права администратора.';
const minPublicationTime = Date.parse('2000-01-01T00:00:00+03:00');

function parsePublicationDate(value: string): Date | null {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value);
  if (!match) return null;

  const [, day, month, year] = match;
  const date = new Date(`${year}-${month}-${day}T00:00:00`);
  if (
    date.getUTCFullYear() < 1
    || date.getFullYear() !== Number(year)
    || date.getMonth() + 1 !== Number(month)
    || date.getDate() !== Number(day)
  ) return null;

  return date;
}

function AdminReviews({ token }: { token: string }) {
  const [query, setQuery] = useState<{ page: number; movieId?: number }>({ page: 1 });
  const [reviews, setReviews] = useState<Awaited<ReturnType<typeof getAdminCriticReviewsApi>> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [authorized, setAuthorized] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [pendingAction, setPendingAction] = useState<'create' | 'delete' | null>(null);
  const pending = pendingAction !== null;
  const [formError, setFormError] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [selectedMovie, setSelectedMovie] = useState<SelectedMovie | null>(null);
  const [filterMovie, setFilterMovie] = useState<SelectedMovie | null>(null);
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

    if (!selectedMovie || !sourceName || !excerpt) {
      setFormError('Выберите фильм, заполните источник и выдержку.');
      return;
    }

    const publishedAt = date ? parsePublicationDate(date) : undefined;
    if (publishedAt === null) {
      setFormError('Введите корректную дату публикации в формате ДД.ММ.ГГГГ.');
      return;
    }
    if (
      publishedAt
      && (publishedAt.getTime() < minPublicationTime || publishedAt.getTime() > Date.now())
    ) {
      setFormError('Укажите дату публикации с 1 января 2000 года по текущий момент.');
      return;
    }

    setFormError('');
    void runMutation('create', async (signal) => {
      const review = await createCriticReviewApi({
        movie_id: selectedMovie.id,
        source_name: sourceName,
        critic_name: read('critic_name') || undefined,
        language: read('language'),
        external_url: read('external_url'),
        title: read('title') || undefined,
        excerpt,
        published_at: publishedAt?.toISOString(),
      }, token, signal);
      if (signal.aborted) return;
      form.reset();
      setSelectedMovie(null);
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

  const filter = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setDeleteError('');
    setLoading(true);
    setQuery({ page: 1, movieId: filterMovie?.id });
  };

  if (forbidden) return <ErrorState message={accessError} />;
  if (!authorized && loading) return <Spinner />;
  if (!authorized) return <ErrorState message={error} onRetry={() => load(1)} />;

  return (
    <div className={styles.container}>
      <h1>Администрирование рецензий критиков</h1>
      {status && <p className={styles.status} role="status">{status}</p>}
      <p className={styles.description}>Рецензии NYT загружаются автоматически. Здесь можно добавить публикацию из другого внешнего источника.</p>
      <div className={styles.columns}>
        <section className={styles.panel}>
          <h2>Добавить рецензию</h2>
          <form onSubmit={createReview} autoComplete="off">
            <fieldset disabled={pending} className={styles.fields}>
              <MoviePicker label="Фильм для рецензии" value={selectedMovie} onChange={setSelectedMovie} disabled={pending} />
              <label>Источник<input name="source_name" placeholder="Название издания, кроме NYT" required /></label>
              <label>
                Язык
                <input name="language" defaultValue="ru" pattern="[a-z]{2}" size={4} maxLength={2} required aria-describedby="admin-language-hint" />
                <small id="admin-language-hint">Двухбуквенный код, например ru или en</small>
              </label>
              <label>Ссылка на публикацию<input name="external_url" type="url" maxLength={2083} required /></label>
              <label>Выдержка<textarea name="excerpt" rows={4} required /></label>
              <label>Автор (необязательно)<input name="critic_name" /></label>
              <label>Заголовок (необязательно)<input name="title" /></label>
              <label>
                Дата публикации (необязательно)
                <input name="published_at" type="text" placeholder="ДД.ММ.ГГГГ" maxLength={10} />
              </label>
              <button className={styles.primary} type="submit">Добавить</button>
            </fieldset>
            {formError && <p className={styles.error} role="alert">{formError}</p>}
          </form>
        </section>

        <section className={styles.panel} aria-busy={loading || pending}>
          <h2>Рецензии</h2>
          <form className={styles.filter} onSubmit={filter} autoComplete="off">
            <MoviePicker label="Фильтр по фильму" value={filterMovie} onChange={setFilterMovie} disabled={pending} />
            <button type="submit" disabled={pending}>Применить</button>
            <button type="button" disabled={pending} onClick={() => {
              setFilterMovie(null);
              setError('');
              setDeleteError('');
              setLoading(true);
              setQuery({ page: 1 });
            }}>Все фильмы</button>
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
                    <Link to={`/movies/${review.movie_id}`}>Открыть фильм</Link>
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
