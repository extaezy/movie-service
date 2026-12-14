import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.tsx';
import { useToast } from '../../context/ToastContext';
import { getApiErrorMessage } from '../../api/errors';
import { getUserProfileApi, updateProfileApi, uploadAvatarApi } from '../../api/profile';
import type { FullProfile } from '../../api/profile';
import { ErrorState } from '../../components/ErrorState/ErrorState';
import { Spinner } from '../../components/Spinner/Spinner';
import styles from './EditProfile.module.css';
import { Avatar } from '../../components/Avatar/Avatar';

const MAX_DISPLAY_NAME_LENGTH = 100;
const MAX_BIO_LENGTH = 1_000;

function ProfileForm({ profile, token }: { profile: FullProfile; token: string }) {
  const { showToast } = useToast();
  const navigate = useNavigate();
  const { updateUserProfile } = useAuth();

  const [displayName, setDisplayName] = useState(profile.display_name ?? '');
  const [bio, setBio] = useState(profile.bio ?? '');
  const [savedProfile, setSavedProfile] = useState(profile);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string>();
  const [isPrivate, setIsPrivate] = useState(profile.is_private);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const pendingSave = useRef<AbortController | null>(null);
  const profilePath = `/profile/${encodeURIComponent(profile.username)}`;

  useEffect(() => () => pendingSave.current?.abort(), []);
  useEffect(() => {
    if (!avatarFile) { setAvatarPreview(undefined); return; }
    const url = URL.createObjectURL(avatarFile);
    setAvatarPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [avatarFile]);

  const changes: Parameters<typeof updateProfileApi>[0] = {};
  if (displayName !== (savedProfile.display_name ?? '')) changes.display_name = displayName || null;
  if (bio !== (savedProfile.bio ?? '')) changes.bio = bio || null;
  if (isPrivate !== savedProfile.is_private) changes.is_private = isPrivate;
  const hasChanges = Object.keys(changes).length > 0 || avatarFile !== null;
  const displayNameTooLong = Array.from(displayName).length > MAX_DISPLAY_NAME_LENGTH;
  const bioTooLong = Array.from(bio).length > MAX_BIO_LENGTH;
  const canSave = hasChanges && !displayNameTooLong && !bioTooLong;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pendingSave.current || !canSave) return;
    const controller = new AbortController();
    pendingSave.current = controller;
    setLoading(true);
    setError('');
    let fieldsSaved = false;
    try {
      if (Object.keys(changes).length > 0) {
        const updated = await updateProfileApi(changes, token, controller.signal);
        if (controller.signal.aborted) return;
        setSavedProfile(updated);
        updateUserProfile(updated);
        fieldsSaved = true;
      }
      if (avatarFile) {
        const updated = await uploadAvatarApi(avatarFile, token, controller.signal);
        if (controller.signal.aborted) return;
        setSavedProfile(updated);
        updateUserProfile(updated);
        setAvatarFile(null);
      }
      if (controller.signal.aborted) return;
      showToast('Профиль обновлён');
      navigate(profilePath);
    } catch (err) {
      if (!controller.signal.aborted) {
        const message = getApiErrorMessage(err, 'Не удалось завершить сохранение. Повторите запрос.');
        setError(fieldsSaved ? `Поля профиля сохранены. Фотография не загружена: ${message}` : message);
      }
    } finally {
      pendingSave.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  return (
    <div className={styles.container}>
      <div className={styles.card}>
        <h1 className={styles.title}>Редактирование профиля</h1>
        <form onSubmit={handleSubmit} className={styles.form} autoComplete="off" aria-busy={loading}>
          <div className={styles.field}>
            <label htmlFor="profile-display-name" className={styles.label}>Отображаемое имя</label>
            <input
              id="profile-display-name"
              type="text"
              className={styles.input}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Ваше имя"
              aria-invalid={displayNameTooLong || undefined}
              aria-describedby={displayNameTooLong ? 'profile-display-name-error' : undefined}
              disabled={loading}
            />
            {displayNameTooLong && (
              <p id="profile-display-name-error" className={styles.error} role="alert">
                Отображаемое имя должно содержать не более {MAX_DISPLAY_NAME_LENGTH} символов.
              </p>
            )}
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
              aria-invalid={bioTooLong || undefined}
              aria-describedby={bioTooLong ? 'profile-bio-error' : undefined}
              disabled={loading}
            />
            {bioTooLong && (
              <p id="profile-bio-error" className={styles.error} role="alert">
                Описание должно содержать не более {MAX_BIO_LENGTH} символов.
              </p>
            )}
          </div>
          <div className={styles.field}>
            <label htmlFor="profile-avatar" className={styles.label}>Фотография профиля</label>
            <Avatar src={avatarPreview ?? savedProfile.avatar_url} name={profile.username} size={96} />
            <input
              id="profile-avatar"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className={styles.input}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
                  setError('Выберите JPEG, PNG или WebP размером до 5 МБ.');
                  setAvatarFile(null);
                  e.target.value = '';
                  return;
                }
                setError('');
                setAvatarFile(file);
              }}
              disabled={loading}
            />
            <span className={styles.label}>JPEG, PNG или WebP, до 5 МБ</span>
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
            <button type="submit" className={styles.saveBtn} disabled={loading || !canSave}>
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
  return <EditProfileView key={user.id} username={user.username} token={accessToken} />;
}
