import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.tsx';
import { useToast } from '../../context/ToastContext';
import { getApiErrorMessage } from '../../api/errors';
import styles from './Login.module.css';

const REMEMBERED_IDENTIFIER_KEY = 'movie_service_remembered_identifier';

const getRememberedIdentifier = () => {
  try {
    return localStorage.getItem(REMEMBERED_IDENTIFIER_KEY) ?? '';
  } catch {
    return '';
  }
};

const saveRememberedIdentifier = (identifier: string) => {
  try {
    if (identifier) localStorage.setItem(REMEMBERED_IDENTIFIER_KEY, identifier);
    else localStorage.removeItem(REMEMBERED_IDENTIFIER_KEY);
  } catch {
    return;
  }
};

export const Login: React.FC = () => {
  const [identifier, setIdentifier] = useState(getRememberedIdentifier);
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(Boolean(identifier));
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const { login } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const handleRememberMeChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const { checked } = event.target;
    setRememberMe(checked);
    if (!checked) saveRememberedIdentifier('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!identifier || !password) {
      setError('Заполните все обязательные поля');
      return;
    }

    setLoading(true);
    try {
      await login({ identifier, password });
      if (rememberMe) saveRememberedIdentifier(identifier);
      showToast('Успешный вход!');
      navigate('/');
    } catch (err: unknown) {
      setError(getApiErrorMessage(err, 'Ошибка входа. Проверьте данные.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className={styles.container}>
      <div className={styles.card}>
        <h1 className={styles.title}>Вход в Movie Service</h1>
        {error && <div className={styles.commonError}>{error}</div>}
        <form onSubmit={handleSubmit} className={styles.form} autoComplete="off">
          <div className={styles.field}>
            <label className={styles.label}>Имя пользователя или email</label>
            <input
              type="text"
              className={styles.input}
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder="Введите username или email"
            />
          </div>
          <div className={styles.field}>
            <label className={styles.label}>Пароль</label>
            <input
              type="password"
              className={styles.input}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Введите пароль"
            />
          </div>
          <label className={styles.rememberMe}>
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={handleRememberMeChange}
              disabled={loading}
            />
            <span>Запомнить меня</span>
          </label>
          <button type="submit" className={styles.submitBtn} disabled={loading}>
            {loading ? 'Вход...' : 'Войти'}
          </button>
        </form>
        <p className={styles.footerText}>
          Нет аккаунта? <Link to="/register" className={styles.link}>Зарегистрироваться</Link>
        </p>
      </div>
    </div>
  );
};
