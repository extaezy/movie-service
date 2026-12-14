import { httpClient } from './httpClient';

export interface TmdbGenre {
  tmdb_id: number;
  name: string;
}

export interface TmdbMovie {
  tmdb_id: number;
  title: string;
  original_title: string | null;
  overview: string | null;
  release_date: string | null;
  poster_path: string | null;
  original_language: string | null;
  genre_ids: number[];
}

interface TmdbMoviePage {
  page: number;
  total_pages: number;
  total_results: number;
  results: TmdbMovie[];
}

type LocalMovieSort = 'rating_desc';

export type TmdbSort = 'popularity_desc' | LocalMovieSort;

interface LocalMovie extends Omit<TmdbMovie, 'genre_ids'> {
  id: number;
  runtime: number | null;
  genres: (TmdbGenre & { id: number })[];
}

interface LocalMoviePage extends Omit<TmdbMoviePage, 'results'> {
  page_size: number;
  results: LocalMovie[];
}

interface LocalCatalogParams {
  page: number;
  q?: string;
  genre_id?: number;
  year?: number;
  sort: LocalMovieSort;
}

interface DiscoverParams {
  page: number;
  tmdb_genre_id?: number;
  year?: number;
  sort: TmdbSort;
}

export const getLocalMoviesApi = async (
  params: LocalCatalogParams,
  signal: AbortSignal,
): Promise<LocalMoviePage> => {
  const { data } = await httpClient.get<LocalMoviePage>('/movies', { params, signal });
  return data;
};

export const getLocalGenresApi = async (signal: AbortSignal): Promise<(TmdbGenre & { id: number })[]> => {
  const { data } = await httpClient.get<(TmdbGenre & { id: number })[]>('/movies/genres', { signal });
  return data;
};

export const getDiscoverMoviesApi = async (
  params: DiscoverParams,
  signal: AbortSignal,
): Promise<TmdbMoviePage> => {
  const response = await httpClient.get<TmdbMoviePage>('/movies/discover', {
    params: params.sort === 'rating_desc' ? { ...params, russian_titles_only: true } : params,
    signal,
    timeout: params.sort === 'rating_desc' ? 15_000 : httpClient.defaults.timeout,
  });
  return response.data;
};

export const searchMoviesApi = async (
  q: string,
  page: number,
  signal: AbortSignal,
  filters: Partial<Pick<DiscoverParams, 'year' | 'sort'>> = {},
): Promise<TmdbMoviePage> => {
  const response = await httpClient.get<TmdbMoviePage>('/movies/search', {
    params: { q, page, ...filters },
    signal,
    timeout: 25_000,
  });
  return response.data;
};

export const getSimilarMoviesApi = async (movieId: string, signal: AbortSignal): Promise<TmdbMovie[]> => {
  const { data } = await httpClient.get<{ results: TmdbMovie[] }>(`/movies/${movieId}/similar`, {
    signal,
    timeout: 45_000,
  });
  return data.results;
};

export const getTmdbPosterUrl = (path: string | null): string =>
  path?.startsWith('/') ? `https://image.tmdb.org/t/p/w500${path}` : '';
