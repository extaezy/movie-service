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
