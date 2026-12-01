import { httpClient } from './httpClient';

export interface CriticReviewResponse {
  id: number;
  movie_id: number;
  source: { id: number; name: string; website_url: string | null };
  critic: { id: number; name: string } | null;
  language: string;
  external_url: string;
  title: string | null;
  excerpt: string;
  published_at: string | null;
}

interface CriticReviewPage {
  page: number;
  page_size: number;
  total_results: number;
  total_pages: number;
  results: CriticReviewResponse[];
}

export const getCriticReviewsApi = async (id: string, page: number, language: string, signal: AbortSignal) => {
  const { data } = await httpClient.get<CriticReviewPage>(`/movies/${id}/critic-reviews`, {
    params: { page, language: language || undefined },
    signal,
  });
  return data;
};

export interface NewCriticReview {
  movie_id: number;
  source_name: string;
  critic_name?: string;
  language: string;
  external_url: string;
  title?: string;
  excerpt: string;
  published_at?: string;
}

export const getAdminCriticReviewsApi = async (page: number, movieId: number | undefined, token: string, signal: AbortSignal) => {
  const { data } = await httpClient.get<CriticReviewPage>('/admin/critic-reviews', {
    params: { page, movie_id: movieId },
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  return data;
};

export const createCriticReviewApi = async (review: NewCriticReview, token: string, signal: AbortSignal) => {
  const { data } = await httpClient.post<CriticReviewResponse>('/admin/critic-reviews', review, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  return data;
};

export const deleteCriticReviewApi = async (id: number, token: string, signal: AbortSignal) => {
  await httpClient.delete(`/admin/critic-reviews/${id}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
};

export interface NytCriticReviewImport {
  source: 'nyt';
  imported: number;
  results: {
    movie_id: number;
    fetched: number;
    imported: number;
    skipped_existing: number;
    skipped_unmatched: number;
  }[];
}

export const importNytCriticReviewsApi = async (movieIds: number[], token: string, signal: AbortSignal) => {
  const { data } = await httpClient.post<NytCriticReviewImport>(
    '/admin/critic-reviews/import',
    { movie_ids: movieIds },
    { headers: { Authorization: `Bearer ${token}` }, signal, timeout: 120_000 },
  );
  return data;
};
