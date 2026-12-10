import { httpClient } from './httpClient';
import type { CurrentUser, User } from '../types';
import type { FullProfile } from './profile';

export interface LoginCredentials {
  identifier: string;
  password: string;
  remember_me: boolean;
}

export interface RegisterData {
  username: string;
  email: string;
  password: string;
  password_confirm: string;
}

export interface RegisterResponse {
  username: string;
  email: string;
}

export interface TokenResponse {
  access_token: string;
  token_type: 'bearer';
}

export const loginApi = async (data: LoginCredentials): Promise<TokenResponse> => {
  const response = await httpClient.post<TokenResponse>('/auth/login', data);
  return response.data;
};

export const logoutApi = async (): Promise<void> => {
  await httpClient.post('/auth/logout', undefined, {
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
  });
};

export const getCurrentUserApi = async (token: string): Promise<User> => {
  const response = await httpClient.get<CurrentUser>('/auth/me', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const { data: profile } = await httpClient.get<FullProfile>(`/users/${encodeURIComponent(response.data.username)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return {
    ...response.data,
    display_name: profile.display_name ?? undefined,
    bio: profile.bio ?? undefined,
    avatar_url: profile.avatar_url ?? undefined,
    is_private: profile.is_private,
  };
};

export const registerApi = async (data: RegisterData): Promise<RegisterResponse> => {
  const response = await httpClient.post<RegisterResponse>('/auth/register', data);
  return response.data;
};
