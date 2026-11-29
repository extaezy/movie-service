import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.tsx';
import { useToast } from '../../context/ToastContext';
import { getApiErrorMessage } from '../../api/errors';
import { getUserProfileApi, updateProfileApi } from '../../api/profile';
import type { FullProfile } from '../../api/profile';
import { ErrorState } from '../../components/ErrorState/ErrorState';
import { Spinner } from '../../components/Spinner/Spinner';
import styles from './EditProfile.module.css';

function ProfileForm({ profile, token }: { profile: FullProfile; token: string }) {
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [displayName, setDisplayName] = useState(profile.display_name ?? '');
  const [bio, setBio] = useState(profile.bio ?? '');
  const [avatarUrl, setAvatarUrl] = useState(profile.avatar_url ?? '');
  const [isPrivate, setIsPrivate] = useState(profile.is_private);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const pendingSave = useRef<AbortController | null>(null);
  const profilePath = `/profile/${encodeURIComponent(profile.username)}`;

  useEffect(() => () => pendingSave.current?.abort(), []);

  const changes: Parameters<typeof updateProfileApi>[0] = {};
  if (displayName !== (profile.display_name ?? '')) changes.display_name = displayName || null;
  if (bio !== (profile.bio ?? '')) changes.bio = bio || null;
  if (avatarUrl.trim() !== (profile.avatar_url ?? '')) changes.avatar_url = avatarUrl.trim() || null;
  if (isPrivate !== profile.is_private) changes.is_private = isPrivate;
  const hasChanges = Object.keys(changes).length > 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pendingSave.current || !hasChanges) return;
    const controller = new AbortController();
    pendingSave.current = controller;
    setLoading(true);
    setError('');
    try {
      await updateProfileApi(changes, token, controller.signal);
      if (controller.signal.aborted) return;
      showToast('Профиль обновлён');
      navigate(profilePath);
    } catch (err) {
      if (!controller.signal.aborted) setError(getApiErrorMessage(err, 'Не удалось обновить профиль.'));
    } finally {
      pendingSave.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  return (
    <div className={styles.container}>
      <div className={styles.card}>
        <h1 className={styles.title}>Редактирование профиля</h1>
        <form onSubmit={handleSubmit} className={styles.form} aria-busy={loading}>
          <div className={styles.field}>
            <label htmlFor="profile-display-name" className={styles.label}>Отображаемое имя</label>
            <input
              id="profile-display-name"
              type="text"
              className={styles.input}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Ваше имя"
              maxLength={100}
              disabled={loading}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="profile-bio" className={styles.label}>Описание</label>
            <textarea
              id="profile-bio"
              className={styles.textarea}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="Пара слов о себе..."
              rows={3}
              maxLength={1000}
              disabled={loading}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="profile-avatar" className={styles.label}>URL аватара</label>
            <input
              id="profile-avatar"
              type="url"
              className={styles.input}
              value={avatarUrl}
              onChange={(e) => setAvatarUrl(e.target.value)}
              placeholder="https://example.com/avatar.jpg"
              maxLength={2083}
              disabled={loading}
            />
          </div>
          <div className={styles.checkboxField}>
            <label className={styles.checkboxLabel}>
              <input
                type="checkbox"
                checked={isPrivate}
                onChange={(e) => setIsPrivate(e.target.checked)}
                disabled={loading}
              />
              Закрытый профиль
            </label>
          </div>
          {error && <p className={styles.error} role="alert">{error}</p>}
          <div className={styles.buttonsRow}>
            <button type="submit" className={styles.saveBtn} disabled={loading || !hasChanges}>
              {loading ? 'Сохранение...' : 'Сохранить'}
            </button>
            <button
              type="button"
              className={styles.cancelBtn}
              disabled={loading}
              onClick={() => navigate(profilePath)}
            >
              Отмена
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function EditProfileView({ username, token }: { username: string; token: string }) {
  const [profile, setProfile] = useState<FullProfile | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    getUserProfileApi(username, token, signal).then(
      (data) => {
        if (signal.aborted) return;
        if ('id' in data) setProfile(data);
        else setError('Не удалось загрузить данные для редактирования.');
      },
      (err: unknown) => {
        if (!signal.aborted) setError(getApiErrorMessage(err, 'Не удалось загрузить профиль.'));
      },
    );
    return () => controller.abort();
  }, [username, token, attempt]);

  if (error) return <ErrorState message={error} onRetry={() => { setError(''); setAttempt(attempt + 1); }} />;
  if (!profile) return <Spinner />;
  return <ProfileForm profile={profile} token={token} />;
}

export function EditProfile() {
  const { user, accessToken } = useAuth();

  if (!user || !accessToken) return <ErrorState message="Войдите, чтобы редактировать профиль." />;
  return <EditProfileView key={accessToken} username={user.username} token={accessToken} />;
}
