import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getLocalMoviesApi, getTmdbPosterUrl } from '../../api/movies';
import { getApiErrorMessage } from '../../api/errors';
import { ErrorState } from '../../components/ErrorState/ErrorState';
import { Spinner } from '../../components/Spinner/Spinner';
import { limitSearchQuery } from '../../searchQuery';
import styles from './Admin.module.css';

export interface SelectedMovie {
  id: number;
  title: string;
  poster_path: string | null;
  release_date: string | null;
}

export function MoviePicker({ label, value, disabled, onChange }: {
  label: string;
  value: SelectedMovie | null;
  disabled: boolean;
  onChange: (movie: SelectedMovie | null) => void;
}) {
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Awaited<ReturnType<typeof getLocalMoviesApi>> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => { setQuery(input.trim()); setPage(1); }, 300);
    return () => clearTimeout(timer);
  }, [input]);

  useEffect(() => {
    if (!query || value) return;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    setResult(null);
    getLocalMoviesApi({ q: query, page, sort: 'rating_desc' }, controller.signal).then(
      (data) => { if (!controller.signal.aborted) setResult(data); },
      (error: unknown) => {
        if (!controller.signal.aborted) setError(getApiErrorMessage(error, 'Не удалось найти фильмы.'));
      },
    ).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [query, page, value, attempt]);

  const choose = (movie: SelectedMovie) => {
    setInput('');
    setQuery('');
    setResult(null);
    setLoading(false);
    onChange(movie);
  };

  const poster = (movie: SelectedMovie) => movie.poster_path ? (
    <img className={styles.moviePoster} src={getTmdbPosterUrl(movie.poster_path)} alt="" loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }} />
  ) : null;
  const year = (movie: SelectedMovie) => movie.release_date?.slice(0, 4) ?? 'Год не указан';

  return (
    <div className={styles.moviePicker}>
      {value ? (
        <>
          <span>{label}</span>
          <div className={styles.selectedMovie}>
            {poster(value)}
            <Link to={`/movies/${value.id}`}>{value.title} · {year(value)}</Link>
            <button type="button" disabled={disabled} onClick={() => onChange(null)}>Изменить</button>
          </div>
        </>
      ) : (
        <>
          <label>
            {label}
            <input type="search" aria-label={`${label}: поиск по названию`} placeholder="Начните вводить название фильма" autoComplete="off" disabled={disabled} value={input}
              onChange={(event) => setInput(limitSearchQuery(event.target.value))} onKeyDown={(event) => {
                if (event.key === 'Enter') { event.preventDefault(); setQuery(input.trim()); setPage(1); }
              }} />
          </label>
          {!query ? <small>Выберите сохранённый фильм по названию, постеру и году.</small> : loading ? <Spinner /> : error ? (
            <ErrorState message={error} onRetry={() => setAttempt((previous) => previous + 1)} />
          ) : result && !result.results.length ? <small>Фильмы не найдены. Откройте нужный фильм в каталоге, чтобы сохранить его.</small> : (
            <>
              <ul className={styles.movieOptions} aria-label={`Результаты: ${label}`}>
                {result?.results.map((movie) => (
                  <li key={movie.id}>
                    <button type="button" className={styles.movieOption} disabled={disabled} onClick={() => choose(movie)}>
                      {poster(movie)}<span>{movie.title}<small>{year(movie)}</small></span>
                    </button>
                  </li>
                ))}
              </ul>
              {result && result.total_pages > 1 && (
                <div className={styles.pagination}>
                  <button type="button" disabled={disabled || page === 1} onClick={() => setPage(page - 1)}>Назад</button>
                  <span>{page} из {result.total_pages}</span>
                  <button type="button" disabled={disabled || page >= result.total_pages} onClick={() => setPage(page + 1)}>Вперёд</button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
