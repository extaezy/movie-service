import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useToast } from '../../context/ToastContext';
import { registerApi } from '../../api/auth';
import { getApiErrorMessage } from '../../api/errors';
import styles from './Register.module.css';

const minPasswordLength = 8;
const maxPasswordLength = 32;
const passwordLengthMessage = `Пароль должен содержать от ${minPasswordLength} до ${maxPasswordLength} символов.`;

export const Register: React.FC = () => {
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const { showToast } = useToast();
  const navigate = useNavigate();

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError('');

    if (!username || !email || !password || !passwordConfirm) {
      setError('Заполните все обязательные поля');
      return;
    }

    const emailField = e.currentTarget.elements.namedItem('email');
    if (emailField instanceof HTMLInputElement && emailField.validity.typeMismatch) {
      setError('Введите корректный адрес электронной почты.');
      return;
    }

    const passwordLength = Array.from(password).length;
    if (passwordLength < minPasswordLength || passwordLength > maxPasswordLength) {
      setError(passwordLengthMessage);
      return;
    }

    if (password !== passwordConfirm) {
      setError('Пароли не совпадают');
      return;
    }

    setLoading(true);
    try {
      await registerApi({
        username,
        email,
        password,
        password_confirm: passwordConfirm,
      });
      showToast('Регистрация успешна');
      navigate('/login');
    } catch (err: unknown) {
      setError(getApiErrorMessage(err, 'Ошибка регистрации. Попробуйте снова.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className={styles.container}>
      <div className={styles.card}>
        <h1 className={styles.title}>Регистрация</h1>
        {error && <div className={styles.commonError} role="alert">{error}</div>}
        <form onSubmit={handleSubmit} className={styles.form} noValidate>
          <div className={styles.field}>
            <label className={styles.label} htmlFor="register-username">Имя пользователя</label>
            <input
              id="register-username"
              type="text"
              className={styles.input}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Например, kinofan"
            />
          </div>
          <div className={styles.field}>
            <label className={styles.label} htmlFor="register-email">Электронная почта</label>
            <input
              id="register-email"
              name="email"
              type="email"
              className={styles.input}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="example@domain.com"
            />
          </div>
          <div className={styles.field}>
            <label className={styles.label} htmlFor="register-password">Пароль</label>
            <input
              id="register-password"
              type="password"
              className={styles.input}
              aria-describedby="register-password-length"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <small className={styles.label} id="register-password-length">От {minPasswordLength} до {maxPasswordLength} символов</small>
          </div>
          <div className={styles.field}>
            <label className={styles.label} htmlFor="register-password-confirm">Подтверждение пароля</label>
            <input
              id="register-password-confirm"
              type="password"
              className={styles.input}
              value={passwordConfirm}
              onChange={(e) => setPasswordConfirm(e.target.value)}
              placeholder="Повторите пароль"
            />
          </div>
          <button type="submit" className={styles.submitBtn} disabled={loading}>
            {loading ? 'Регистрация...' : 'Зарегистрироваться'}
          </button>
        </form>
        <p className={styles.footerText}>
          Уже есть аккаунт? <Link to="/login" className={styles.link}>Войти</Link>
        </p>
      </div>
    </div>
  );
};
