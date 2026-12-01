import React, { createContext, useContext, useState, useEffect } from 'react';
import { isAxiosError } from 'axios';
import type { User } from '../types';
import { getCurrentUserApi, loginApi } from '../api/auth';
import type { LoginCredentials } from '../api/auth';
import { getApiErrorMessage } from '../api/errors';
import { ErrorState } from '../components/ErrorState/ErrorState';
import { Spinner } from '../components/Spinner/Spinner';

const ACCESS_TOKEN_KEY = 'movie_service_access_token';

interface AuthContextType {
  user: User | null;
  accessToken: string | null;
  loading: boolean;
  login: (credentials: LoginCredentials) => Promise<void>;
  logout: () => void;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState('');

  const fetchUser = async () => {
    setLoading(true);
    setError('');
    const token = sessionStorage.getItem(ACCESS_TOKEN_KEY);

    try {
      if (!token) {
        setUser(null);
        return;
      }

      const currentUser = await getCurrentUserApi(token);
      if (sessionStorage.getItem(ACCESS_TOKEN_KEY) === token) setUser(currentUser);
    } catch (err: unknown) {
      if (sessionStorage.getItem(ACCESS_TOKEN_KEY) !== token) return;
      if (isAxiosError(err) && err.response?.status === 401) {
        sessionStorage.removeItem(ACCESS_TOKEN_KEY);
        setUser(null);
      } else {
        setError(getApiErrorMessage(err, 'Не удалось загрузить текущего пользователя.'));
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchUser();
  }, []);

  const login = async (credentials: LoginCredentials) => {
    const { access_token } = await loginApi(credentials);
    const currentUser = await getCurrentUserApi(access_token);
    sessionStorage.setItem(ACCESS_TOKEN_KEY, access_token);
    setUser(currentUser);
  };

  const logout = () => {
    sessionStorage.removeItem(ACCESS_TOKEN_KEY);
    setUser(null);
    setError('');
    setLoading(false);
  };
  const accessToken = user ? sessionStorage.getItem(ACCESS_TOKEN_KEY) : null;

  return (
    <AuthContext.Provider value={{ user, accessToken, loading, login, logout, refreshUser: fetchUser }}>
      {loading ? <Spinner /> : error ? <ErrorState message={error} onRetry={fetchUser} /> : children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
};
