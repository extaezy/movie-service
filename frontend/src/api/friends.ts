import { httpClient } from './httpClient';

export type ProfileFriendshipStatus = 'accepted' | 'incoming' | 'outgoing' | 'none';

export const getProfileFriendshipStatusApi = async (username: string, token: string, signal: AbortSignal) => {
  const { data } = await httpClient.get<{ status: ProfileFriendshipStatus }>(`/friends/status/${encodeURIComponent(username)}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  return data.status;
};

export interface FriendUser {
  id: string;
  username: string;
  avatar_url: string | null;
}

interface FriendRequest {
  id: number;
  sender: FriendUser;
  created_at: string;
}

interface FriendPage<T> {
  page: number;
  page_size: number;
  total_results: number;
  total_pages: number;
  results: T[];
}

export const searchUsersApi = async (q: string, page: number, token: string, signal: AbortSignal) => {
  const { data } = await httpClient.get<FriendPage<Pick<FriendUser, 'username' | 'avatar_url'>>>('/users', {
    params: { q, page },
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  return data;
};

export const getFriendsApi = async (page: number, token: string, signal: AbortSignal) => {
  const { data } = await httpClient.get<FriendPage<FriendUser>>('/friends', {
    params: { page },
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  return data;
};

export const getIncomingRequestsApi = async (page: number, token: string, signal: AbortSignal) => {
  const { data } = await httpClient.get<FriendPage<FriendRequest>>('/friends/requests', {
    params: { page },
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
  return data;
};

export const sendFriendRequestApi = async (username: string, token: string, signal: AbortSignal) => {
  await httpClient.post(`/friends/requests/by-username/${encodeURIComponent(username)}`, undefined, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
};

export const decideFriendRequestApi = async (id: number, decision: 'accept' | 'reject', token: string, signal: AbortSignal) => {
  await httpClient.post(`/friends/requests/${id}/${decision}`, undefined, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
};

export const removeFriendApi = async (id: string, token: string, signal: AbortSignal) => {
  await httpClient.delete(`/friends/${id}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  });
};
