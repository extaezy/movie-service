import React, { createContext, useContext, useState, useEffect } from 'react';
import { isAxiosError } from 'axios';
import type { User } from '../types';
import { getCurrentUserApi, loginApi, logoutApi } from '../api/auth';
import type { LoginCredentials } from '../api/auth';
import { getApiErrorMessage } from '../api/errors';
import { ErrorState } from '../components/ErrorState/ErrorState';
import { Spinner } from '../components/Spinner/Spinner';
import type { FullProfile } from '../api/profile';
import {
  clearSession, getAccessToken, getSessionVersion, invalidateSessionRequests,
  refreshAccessToken, saveAccessToken, SESSION_EXPIRED_EVENT,
} from '../api/httpClient';

interface AuthContextType {
  user: User | null;
  accessToken: string | null;
  loading: boolean;
  login: (credentials: LoginCredentials) => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  updateUserProfile: (profile: FullProfile) => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState('');

  const fetchUser = async () => {
    setLoading(true);
    setError('');
    const version = getSessionVersion();

    try {
      const token = getAccessToken() ?? await refreshAccessToken();
      const currentUser = await getCurrentUserApi(token);
      if (getSessionVersion() === version) setUser(currentUser);
    } catch (err: unknown) {
      if (getSessionVersion() !== version) return;
      if (isAxiosError(err) && err.response?.status === 401) {
        clearSession();
      } else {
        setError(getApiErrorMessage(err, 'Не удалось загрузить текущего пользователя.'));
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const handleSessionExpired = () => {
      setUser(null);
      setError('');
      setLoading(false);
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);
    fetchUser();
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);
  }, []);

  const login = async (credentials: LoginCredentials) => {
    const { access_token } = await loginApi(credentials);
    saveAccessToken(access_token);
    const version = getSessionVersion();
    const currentUser = await getCurrentUserApi(access_token);
    if (getSessionVersion() === version) setUser(currentUser);
  };

  const logout = async () => {
    invalidateSessionRequests();
    await logoutApi();
    clearSession();
    setUser(null);
    setError('');
    setLoading(false);
  };
  const accessToken = user ? getAccessToken() : null;
  const updateUserProfile = (profile: FullProfile) => {
    setUser((current) => current?.id === profile.id ? {
      ...current,
      display_name: profile.display_name ?? undefined,
      bio: profile.bio ?? undefined,
      avatar_url: profile.avatar_url ?? undefined,
      is_private: profile.is_private,
    } : current);
  };

  return (
    <AuthContext.Provider value={{ user, accessToken, loading, login, logout, refreshUser: fetchUser, updateUserProfile }}>
      {loading ? <Spinner /> : error ? <ErrorState message={error} onRetry={fetchUser} /> : children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
};
