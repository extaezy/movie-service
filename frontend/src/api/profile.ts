import { httpClient } from './httpClient';

interface ProfilePreview {
  username: string;
  avatar_url: string | null;
}

export interface FullProfile extends ProfilePreview {
  id: string;
  display_name: string | null;
  bio: string | null;
  is_private: boolean;
}

export type UserProfile = ProfilePreview | FullProfile;

type ProfileChanges = Partial<Pick<FullProfile, 'display_name' | 'bio' | 'avatar_url' | 'is_private'>>;

export interface ProfileRating {
  movie_id: number;
  score: number;
  created_at: string;
  updated_at: string;
}

export interface ProfileReview {
  id: number;
  movie_id: number;
  text: string;
  contains_spoilers: boolean;
  created_at: string;
  author_username: string;
}

interface ProfilePage<Result> {
  page: number;
  page_size: number;
  total_results: number;
  total_pages: number;
  results: Result[];
}

export const getUserProfileApi = async (username: string, token: string | null, signal: AbortSignal) => {
  const { data } = await httpClient.get<UserProfile>(`/users/${encodeURIComponent(username)}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    signal,
  });
  return data;
};

export const updateProfileApi = async (changes: ProfileChanges, token: string, signal: AbortSignal) => {
  const { data } = await httpClient.patch<FullProfile>('/users/me/profile', changes, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  return data;
};

export const uploadAvatarApi = async (file: File, token: string, signal: AbortSignal) => {
  const form = new FormData();
  form.append('file', file);
  const { data } = await httpClient.post<FullProfile>('/users/me/avatar', form, {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'multipart/form-data' },
    signal,
  });
  return data;
};

export const getProfileRatingsApi = async (username: string, page: number, token: string | null, signal: AbortSignal) => {
  const { data } = await httpClient.get<ProfilePage<ProfileRating>>(`/users/${encodeURIComponent(username)}/ratings`, {
    params: { page },
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    signal,
  });
  return data;
};

export const getProfileReviewsApi = async (username: string, page: number, token: string | null, signal: AbortSignal) => {
  const { data } = await httpClient.get<ProfilePage<ProfileReview>>(`/users/${encodeURIComponent(username)}/reviews`, {
    params: { page },
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    signal,
  });
  return data;
};

export const findProfileMovieReviewApi = async (
  username: string,
  movieId: number,
  token: string,
  signal: AbortSignal,
): Promise<ProfileReview | null> => {
  let page = 1;
  let totalPages = 1;
  while (page <= totalPages && !signal.aborted) {
    const response = await getProfileReviewsApi(username, page, token, signal);
    const review = response.results.find((item) => item.movie_id === movieId);
    if (review) return review;
    totalPages = response.total_pages;
    page += 1;
  }
  return null;
};
