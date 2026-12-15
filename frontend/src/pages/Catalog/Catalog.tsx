import React, { useCallback, useState, useEffect, useRef } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { MovieCard } from '../../components/MovieCard/MovieCard';
import { Spinner } from '../../components/Spinner/Spinner';
import { EmptyState } from '../../components/EmptyState/EmptyState';
import { ErrorState } from '../../components/ErrorState/ErrorState';
import { getApiErrorMessage } from '../../api/errors';
import { addMovieListEntryApi, getMovieListApi, removeMovieListEntryApi } from '../../api/lists';
import { openTmdbMovieApi } from '../../api/movieDetail';
import { getDiscoverMoviesApi, getLocalGenresApi, getLocalMoviesApi, getTmdbPosterUrl, searchMoviesApi } from '../../api/movies';
import type { TmdbGenre, TmdbMovie, TmdbSort } from '../../api/movies';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import styles from './Catalog.module.css';
import { Pagination } from '../../components/Pagination/Pagination';
import { limitSearchQuery, MAX_SEARCH_QUERY_LENGTH } from '../../searchQuery';
import { useCatalogScrollRestoration } from './useCatalogScrollRestoration';

// Загрузка жанров при монтировании
// если жанры не загрузились, не критично для каталога
const tmdbGenres: TmdbGenre[] = [
  { tmdb_id: 28, name: 'Боевик' },
  { tmdb_id: 37, name: 'Вестерн' },
  { tmdb_id: 10752, name: 'Военный' },
  { tmdb_id: 9648, name: 'Детектив' },
  { tmdb_id: 99, name: 'Документальный' },
  { tmdb_id: 18, name: 'Драма' },
  { tmdb_id: 36, name: 'История' },
  { tmdb_id: 35, name: 'Комедия' },
  { tmdb_id: 80, name: 'Криминал' },
  { tmdb_id: 10749, name: 'Мелодрама' },
  { tmdb_id: 10402, name: 'Музыка' },
  { tmdb_id: 16, name: 'Мультфильм' },
  { tmdb_id: 12, name: 'Приключения' },
  { tmdb_id: 10751, name: 'Семейный' },
  { tmdb_id: 10770, name: 'Телефильм' },
  { tmdb_id: 53, name: 'Триллер' },
  { tmdb_id: 27, name: 'Ужасы' },
  { tmdb_id: 878, name: 'Фантастика' },
  { tmdb_id: 14, name: 'Фэнтези' },
];

type CatalogMovie = Pick<TmdbMovie, 'tmdb_id' | 'title' | 'release_date' | 'poster_path'> & {
  id?: number;
  genres?: { id: number; tmdb_id: number; name: string }[];
  genre_ids?: number[];
};
const quickLists = ['watchlist', 'favorite'] as const;
type QuickList = typeof quickLists[number];

async function loadListMembership(username: string, list: QuickList, token: string, signal: AbortSignal) {
  const entries = new Map<number, number>();
  let page = 1;
  let lastPage = 1;
  while (page <= lastPage) {
    const result = await getMovieListApi(username, list, page, token, signal);
    for (const movie of result.results) entries.set(movie.tmdb_id, movie.id);
    lastPage = result.total_pages;
    page++;
  }
  return entries;
}

const CatalogResults = ({ local }: { local: boolean }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const queryKey = searchParams.toString();
  const [loadedQuery, setLoadedQuery] = useState<string | null>(null);
  const [movies, setMovies] = useState<CatalogMovie[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState('');
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [localGenres, setLocalGenres] = useState<Awaited<ReturnType<typeof getLocalGenresApi>>>([]);
  const [genreError, setGenreError] = useState('');
  useEffect(() => {
    if (!local) return;
    const controller = new AbortController();
    setGenreError('');
    getLocalGenresApi(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setLocalGenres(data); },
      (error) => { if (!controller.signal.aborted) setGenreError(getApiErrorMessage(error, 'Не удалось загрузить жанры.')); },
    );
    return () => controller.abort();
  }, [local, catalogAttempt]);
  const { user, accessToken } = useAuth();
  const { showToast } = useToast();
  const username = user?.username;
  const [lists, setLists] = useState<Record<QuickList, Map<number, number>> | null>(null);
  const [listError, setListError] = useState('');
  const [listAttempt, setListAttempt] = useState(0);
  const [pendingMovies, setPendingMovies] = useState<number[]>([]);
  const listRequest = useRef<AbortController | null>(null);
  const pendingActions = useRef(new Set<number>());

  useEffect(() => {
    setLists(null);
    setListError('');
    setPendingMovies([]);
    if (!username || !accessToken) return;
    const controller = new AbortController();
    listRequest.current = controller;
    const { signal } = controller;
    Promise.all(quickLists.map((list) => loadListMembership(username, list, accessToken, signal)))
      .then(([watchlist, favorite]) => {
        if (!signal.aborted) setLists({ watchlist, favorite });
      })
      .catch((error: unknown) => {
        if (!signal.aborted) {
          setListError(getApiErrorMessage(error, 'Не удалось загрузить списки фильмов.'));
          controller.abort();
        }
      });
    return () => {
      controller.abort();
      listRequest.current = null;
      pendingActions.current.clear();
    };
  }, [username, accessToken, listAttempt]);

  const toggleList = async (movie: CatalogMovie, list: QuickList) => {
    const signal = listRequest.current?.signal;
    if (!lists || !accessToken || !signal || pendingActions.current.has(movie.tmdb_id)) return;
    const existingId = lists[list].get(movie.tmdb_id);
    pendingActions.current.add(movie.tmdb_id);
    setPendingMovies((previous) => [...previous, movie.tmdb_id]);
    try {
      const movieId = existingId ?? movie.id
        ?? Number((await openTmdbMovieApi(String(movie.tmdb_id), signal)).id);
      if (existingId !== undefined) {
        await removeMovieListEntryApi(movieId, list, accessToken, signal);
      } else {
        await addMovieListEntryApi(String(movieId), list, accessToken, signal);
      }
      if (signal.aborted) return;
      setLists((previous) => {
        if (!previous) return previous;
        const updated = new Map(previous[list]);
        if (existingId !== undefined) updated.delete(movie.tmdb_id);
        else updated.set(movie.tmdb_id, movieId);
        return { ...previous, [list]: updated };
      });
      showToast(existingId !== undefined ? 'Фильм удалён из списка' : 'Фильм добавлен в список');
    } catch (error) {
      if (!signal.aborted) showToast(getApiErrorMessage(error, 'Не удалось обновить список.'));
    } finally {
      if (!signal.aborted) {
        pendingActions.current.delete(movie.tmdb_id);
        setPendingMovies((previous) => previous.filter((id) => id !== movie.tmdb_id));
      }
    }
  };

  // Фильтры и поиск
  const appliedQuery = (searchParams.get('q') ?? '').trim();
  const searching = !local && Boolean(appliedQuery);
  const genreParam = local ? 'genre_id' : 'tmdb_genre_id';
  const rawGenre = searchParams.get(genreParam) ?? '';
  const selectedGenre = !searching && /^\d+$/.test(rawGenre) && Number(rawGenre) >= 1 && Number(rawGenre) <= 2147483647 ? rawGenre : '';
  const yearFilter = (searchParams.get('year') ?? '').trim();
  const sort: TmdbSort = !local && searchParams.get('sort') === 'popularity_desc'
    ? 'popularity_desc'
    : 'rating_desc';
  const [draft, setDraft] = useState({ query: appliedQuery, year: yearFilter, genre: selectedGenre, sort });
  const genreDisabled = !local && Boolean(draft.query.trim());
  const updateParams = useCallback((changes: Record<string, string>, replace = false) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      for (const [name, value] of Object.entries(changes)) {
        if (value) next.set(name, value);
        else next.delete(name);
      }
      return next;
    }, { replace });
  }, [setSearchParams]);

  // Пагинация
  const rawPage = searchParams.get('page');
  const validPage = rawPage !== null && /^\d+$/.test(rawPage) && Number(rawPage) >= 1 && Number(rawPage) <= (local ? 2147483647 : 500);
  const page = validPage ? Number(rawPage) : 1;
  const setPage = useCallback((number: number, replace = false) => {
    updateParams({ page: number === 1 ? '' : String(number) }, replace);
  }, [updateParams]);
  const [totalPages, setTotalPages] = useState<number>(1);
  useCatalogScrollRestoration(!loading && loadedQuery === queryKey);

  const needsGenreReset = searching && searchParams.has('tmdb_genre_id');
  useEffect(() => {
    if (needsGenreReset) updateParams({ tmdb_genre_id: '', page: '' }, true);
    else if (rawPage !== null && !validPage) setPage(1, true);
  }, [needsGenreReset, rawPage, validPage, setPage, updateParams]);

  const year = yearFilter ? Number(yearFilter) : undefined;
  const invalidYear = yearFilter !== '' && !/^[1-9]\d{3}$/.test(yearFilter);
  const invalidSearch = Array.from(appliedQuery).length > MAX_SEARCH_QUERY_LENGTH;

  useEffect(() => {
    setDraft({ query: appliedQuery, year: yearFilter, genre: selectedGenre, sort });
  }, [appliedQuery, yearFilter, selectedGenre, sort, location.key]);

  const changeSearch = (query: string) => {
    setDraft((current) => ({ ...current, query, genre: !local && query.trim() ? '' : current.genre }));
  };

  const applyFilters = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    updateParams({
      q: draft.query.trim(),
      year: draft.year.trim(),
      [genreParam]: genreDisabled ? '' : draft.genre,
      sort: draft.sort,
      page: '',
    });
  };

  // Загрузка фильмов
  useEffect(() => {
    if (needsGenreReset || (rawPage !== null && !validPage)) return;
    if (invalidYear || invalidSearch) {
      setLoading(false);
      setLoadedQuery(queryKey);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError('');

    const request = local
      ? getLocalMoviesApi({
          page,
          year,
          q: appliedQuery,
          genre_id: selectedGenre ? Number(selectedGenre) : undefined,
          sort: 'rating_desc',
        }, controller.signal)
      : searching
        ? searchMoviesApi(appliedQuery, page, controller.signal, { year, sort })
        : getDiscoverMoviesApi({
            page,
            tmdb_genre_id: selectedGenre ? Number(selectedGenre) : undefined,
            year,
            sort,
          }, controller.signal);

    request
      .then((data) => {
        if (controller.signal.aborted) return;
        if (page > Math.max(1, data.total_pages)) {
          setPage(Math.max(1, data.total_pages), true);
          return;
        }
        setMovies(data.results);
        setTotalPages(local ? data.total_pages : Math.min(data.total_pages, 500));
        setLoadedQuery(queryKey);
      })
      .catch((requestError) => {
        if (!controller.signal.aborted) {
          setError(getApiErrorMessage(requestError, 'Не удалось загрузить фильмы.'));
          setLoadedQuery(queryKey);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [local, appliedQuery, searching, selectedGenre, year, sort, page, catalogAttempt, invalidYear, invalidSearch, needsGenreReset, rawPage, validPage, queryKey, setPage]);

  const retryCatalog = () => setCatalogAttempt((attempt) => attempt + 1);
  const genreOptions = local
    ? localGenres.map(({ id, name }) => ({ id, name }))
    : tmdbGenres.map(({ tmdb_id, name }) => ({ id: tmdb_id, name }));

  return (
    <>
      <form className={styles.filtersBar} onSubmit={applyFilters} autoComplete="off" role="search" aria-label="Поиск фильмов">
        <input
          type="text"
          autoComplete="off"
          className={styles.searchInput}
          placeholder="Поиск по названию..."
          aria-label="Поиск по названию"
          value={draft.query}
          onChange={(e) => changeSearch(limitSearchQuery(e.target.value))}
        />
        <select
          className={styles.select}
          aria-label="Жанр"
          disabled={genreDisabled}
          value={genreDisabled ? '' : draft.genre}
          onChange={(e) => setDraft({ ...draft, genre: e.target.value })}
        >
          <option value="">Все жанры</option>
          {genreOptions.map((genre) => (
            <option key={genre.id} value={genre.id}>
              {genre.name}
            </option>
          ))}
        </select>
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          className={styles.yearInput}
          placeholder="Год"
          aria-label="Год выпуска"
          value={draft.year}
          onChange={(e) => setDraft({ ...draft, year: e.target.value })}
        />
        <select
          className={styles.select}
          aria-label="Сортировка"
          value={draft.sort}
          onChange={(e) => setDraft({ ...draft, sort: e.target.value === 'rating_desc' ? 'rating_desc' : 'popularity_desc' })}
        >
          {!local && <option value="popularity_desc">По популярности</option>}
          <option value="rating_desc">Лучшие по оценкам TMDB</option>
        </select>
        <button type="submit" className={styles.searchButton}>Найти</button>
      </form>

      {listError && <ErrorState message={listError} onRetry={() => setListAttempt((previous) => previous + 1)} />}
      {genreError && <ErrorState message={genreError} onRetry={retryCatalog} />}
      {invalidYear ? (
        <EmptyState message="Ничего не найдено" />
      ) : loading ? (
        <Spinner />
      ) : invalidSearch ? (
        <ErrorState message={`Введите до ${MAX_SEARCH_QUERY_LENGTH} символов для поиска.`} />
      ) : error ? (
        <ErrorState message={error} onRetry={retryCatalog} />
      ) : (
        <>
          {movies.length === 0 ? (
            <EmptyState message={local && !appliedQuery && !selectedGenre && year === undefined && totalPages === 0
              ? 'В каталоге пока нет фильмов'
              : 'Ничего не найдено'} />
          ) : (
            <div className={styles.grid}>
              {movies.map((movie) => (
                <MovieCard
                  key={movie.id ?? movie.tmdb_id}
                  to={movie.id === undefined ? `/movies/tmdb/${movie.tmdb_id}` : `/movies/${movie.id}`}
                  movie={{
                    id: String(movie.id ?? movie.tmdb_id),
                    title: movie.title,
                    poster_url: getTmdbPosterUrl(movie.poster_path),
                    year: movie.release_date ? Number(movie.release_date.slice(0, 4)) : undefined,
                    genres: movie.genres?.map((genre) => genre.name) ?? movie.genre_ids?.flatMap((id) => {
                      const genre = tmdbGenres.find((item) => item.tmdb_id === id);
                      return genre ? [genre.name] : [];
                    }) ?? [],
                    is_watchlist: lists?.watchlist.has(movie.tmdb_id),
                    is_favorite: lists?.favorite.has(movie.tmdb_id),
                  }}
                  actionsDisabled={pendingMovies.includes(movie.tmdb_id)}
                  onAddToWatchlist={lists ? () => void toggleList(movie, 'watchlist') : undefined}
                  onToggleFavorite={lists ? () => void toggleList(movie, 'favorite') : undefined}
                />
              ))}
            </div>
          )}

          <Pagination page={page} totalPages={totalPages} onChange={(number) => setPage(number)} />
        </>
      )}
    </>
  );
};

export const Catalog: React.FC = () => {
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const local = searchParams.get('catalog') === 'local';

  return (
    <div className={styles.container}>
      <nav className={styles.catalogNav} aria-label="Источник фильмов">
        <Link to="/" className={styles.catalogLink} aria-current={local ? undefined : 'page'}>
          Все фильмы
        </Link>
        <Link to="/?catalog=local" className={styles.catalogLink} aria-current={local ? 'page' : undefined}>
          В каталоге
        </Link>
      </nav>
      <CatalogResults key={`${local ? 'local' : 'tmdb'}:${user?.id ?? ''}`} local={local} />
    </div>
  );
};
