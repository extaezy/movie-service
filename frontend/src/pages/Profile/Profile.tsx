import { useEffect, useRef, useState } from 'react';
import { isAxiosError } from 'axios';
import { Link, useParams } from 'react-router-dom';
import { getApiErrorMessage } from '../../api/errors';
import { getProfileFriendshipStatusApi, sendFriendRequestApi } from '../../api/friends';
import type { ProfileFriendshipStatus } from '../../api/friends';
import { getMovieListApi } from '../../api/lists';
import type { ListType } from '../../api/lists';
import { getMovieDetailApi } from '../../api/movieDetail';
import { getTmdbPosterUrl } from '../../api/movies';
import { getProfileRatingsApi, getProfileReviewsApi, getUserProfileApi } from '../../api/profile';
import type { UserProfile } from '../../api/profile';
import { EmptyState } from '../../components/EmptyState/EmptyState';
import { ErrorState } from '../../components/ErrorState/ErrorState';
import { MovieCard } from '../../components/MovieCard/MovieCard';
import { Spinner } from '../../components/Spinner/Spinner';
import { useAuth } from '../../context/AuthContext';
import styles from './Profile.module.css';
import { Avatar } from '../../components/Avatar/Avatar';

const profileTabs = { lists: 'Списки', ratings: 'Оценки', reviews: 'Рецензии' };
const listTabs = { watchlist: 'Планирую посмотреть', watched: 'Просмотрено', favorite: 'Любимое' };

type ProfileTab = keyof typeof profileTabs;

interface ProfileRequest {
  username: string;
  token: string | null;
}

async function loadProfileSection(
  { username, token }: ProfileRequest,
  tab: ProfileTab,
  listType: ListType,
  page: number,
  signal: AbortSignal,
) {
  if (tab === 'lists') {
    const { results, total_pages } = await getMovieListApi(username, listType, page, token, signal);
    return { tab, entries: results, totalPages: total_pages };
  }

  const loadMovie = async (id: number) => {
    try {
      return await getMovieDetailApi(String(id), signal);
    } catch {
      return { title: `Фильм №${id}`, poster_url: '', release_date: undefined };
    }
  };

  if (tab === 'ratings') {
    const { results, total_pages } = await getProfileRatingsApi(username, page, token, signal);
    const entries = await Promise.all(results.map(async (rating) => ({
      ...rating,
      movie: await loadMovie(rating.movie_id),
    })));
    return { tab, entries, totalPages: total_pages };
  }

  const { results, total_pages } = await getProfileReviewsApi(username, page, token, signal);
  const entries = await Promise.all(results.map(async (review) => ({
    ...review,
    movie: await loadMovie(review.movie_id),
  })));
  return { tab, entries, totalPages: total_pages };
}

const emptyMessages = { lists: 'Список пуст', ratings: 'Нет оценок', reviews: 'Нет рецензий' };

function ProfileSection({
  username, token, tab, listType, isOwnProfile,
}: ProfileRequest & { tab: ProfileTab; listType: ListType; isOwnProfile: boolean }) {
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [section, setSection] = useState<Awaited<ReturnType<typeof loadProfileSection>> | null>(null);
  const [error, setError] = useState('');
  const [revealedSpoilers, setRevealedSpoilers] = useState<number[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    loadProfileSection({ username, token }, tab, listType, page, signal).then(
      (data) => { if (!signal.aborted) setSection(data); },
      (err: unknown) => {
        if (!signal.aborted) setError(getApiErrorMessage(err, 'Не удалось загрузить раздел профиля.'));
      },
    );
    return () => controller.abort();
  }, [username, token, tab, listType, page, attempt]);

  const changePage = (nextPage: number) => {
    setSection(null);
    setPage(nextPage);
  };

  if (error) return <ErrorState message={error} onRetry={() => { setError(''); setAttempt(attempt + 1); }} />;
  if (!section) return <Spinner />;

  return (
    <>
      {section.entries.length === 0 && <EmptyState message={emptyMessages[tab]} />}
      {section.tab === 'lists' && (
        <div className={styles.moviesGrid}>
          {section.entries.map((movie) => (
            <MovieCard
              key={movie.id}
              movie={{
                id: String(movie.id),
                title: movie.title,
                poster_url: getTmdbPosterUrl(movie.poster_path),
                is_favorite: listType === 'favorite',
                year: movie.release_date ? Number(movie.release_date.slice(0, 4)) : undefined,
              }}
              to={`/movies/${movie.id}`}
            />
          ))}
        </div>
      )}
      {section.tab === 'ratings' && (
        <div className={styles.moviesGrid}>
          {section.entries.map(({ movie_id, score, movie }) => (
            <div key={movie_id} className={styles.ratedCardWrapper}>
              <MovieCard
                movie={{
                  id: String(movie_id),
                  title: movie.title,
                  poster_url: movie.poster_url,
                  year: movie.release_date ? Number(movie.release_date.slice(0, 4)) : undefined,
                }}
                to={`/movies/${movie_id}`}
              />
              <div className={styles.ratingBadge}>★ {score}</div>
            </div>
          ))}
        </div>
      )}
      {section.tab === 'reviews' && (
        <div className={styles.reviewsList}>
          {section.entries.map((review) => (
            <div key={review.id} className={styles.reviewCard}>
              <div className={styles.reviewHeader}>
                <Link to={`/movies/${review.movie_id}`} className={styles.movieLink}>{review.movie.title}</Link>
                <span className={styles.reviewDate}>{new Date(review.created_at).toLocaleDateString('ru-RU')}</span>
              </div>
              {review.contains_spoilers && <span className={styles.spoilerTag}>Спойлер</span>}
              {review.contains_spoilers && !isOwnProfile && !revealedSpoilers.includes(review.id) ? (
                <button
                  type="button"
                  className={styles.revealSpoilerBtn}
                  onClick={() => setRevealedSpoilers((previous) => [...previous, review.id])}
                >
                  Показать рецензию со спойлером
                </button>
              ) : <p className={styles.reviewBody}>{review.text}</p>}
            </div>
          ))}
        </div>
      )}
      {(page > 1 || section.totalPages > 1) && (
        <nav className={styles.pagination} aria-label="Страницы раздела">
          <button type="button" className={styles.subTabBtn} disabled={page === 1} onClick={() => changePage(page - 1)}>
            Назад
          </button>
          <span>Страница {page}</span>
          <button type="button" className={styles.subTabBtn} disabled={page >= section.totalPages} onClick={() => changePage(page + 1)}>
            Далее
          </button>
        </nav>
      )}
    </>
  );
}

function ProfileView({ username, token, isOwnProfile }: ProfileRequest & { isOwnProfile: boolean }) {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  // Активная вкладка: 'lists' | 'ratings' | 'reviews'
  const [activeTab, setActiveTab] = useState<ProfileTab>('lists');
  // Подвкладка для списков: 'watchlist' | 'watched' | 'favorite'
  const [activeListSubTab, setActiveListSubTab] = useState<ListType>('watchlist');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    getUserProfileApi(username, token, signal).then(
      (data) => { if (!signal.aborted) setProfile(data); },
      (err: unknown) => {
        if (!signal.aborted) setError(getApiErrorMessage(err, 'Не удалось загрузить профиль.'));
      },
    );
    return () => controller.abort();
  }, [username, token, attempt]);

  if (error) return <ErrorState message={error} onRetry={() => { setError(''); setAttempt(attempt + 1); }} />;
  if (!profile) return <Spinner />;

  const fullProfile = 'id' in profile ? profile : null;

  return (
    <div className={styles.container}>
      {/* Шапка профиля */}
      <div className={styles.profileHeader}>
        <Avatar src={profile.avatar_url} name={profile.username} size={120} className={styles.avatar} />
        <div className={styles.profileInfo}>
          <h1 className={styles.displayName}>{fullProfile?.display_name || profile.username}</h1>
          {fullProfile?.display_name && <span className={styles.username}>@{profile.username}</span>}
          {fullProfile?.bio && <p className={styles.bio}>{fullProfile.bio}</p>}
        </div>
        {isOwnProfile ? (
          <div className={styles.profileActions}>
            <Link to="/profile/me/edit" className={styles.editBtn}>Редактировать профиль</Link>
          </div>
        ) : token && <FriendRequestButton username={profile.username} token={token} />}
      </div>

      {/* Если закрытый профиль и не друг */}
      {!fullProfile ? (
        <div className={styles.privateNotice}>Этот профиль закрыт.</div>
      ) : (
        <>
          {/* Табы профиля */}
          <div className={styles.tabsBar}>
            {(Object.keys(profileTabs) as ProfileTab[]).map((tab) => (
              <button
                key={tab}
                type="button"
                className={`${styles.tabBtn} ${activeTab === tab ? styles.activeTab : ''}`}
                aria-pressed={activeTab === tab}
                onClick={() => setActiveTab(tab)}
              >
                {profileTabs[tab]}
              </button>
            ))}
          </div>

          {/* Содержимое вкладок */}
          <div className={styles.tabContent}>
            {activeTab === 'lists' && (
              <div className={styles.subTabsBar}>
                {(Object.keys(listTabs) as ListType[]).map((listType) => (
                  <button
                    key={listType}
                    type="button"
                    className={`${styles.subTabBtn} ${activeListSubTab === listType ? styles.activeSubTab : ''}`}
                    aria-pressed={activeListSubTab === listType}
                    onClick={() => setActiveListSubTab(listType)}
                  >
                    {listTabs[listType]}
                  </button>
                ))}
              </div>
            )}
            <ProfileSection
              key={`${activeTab}:${activeListSubTab}`}
              username={username}
              token={token}
              tab={activeTab}
              listType={activeListSubTab}
              isOwnProfile={isOwnProfile}
            />
          </div>
        </>
      )}
    </div>
  );
}

function FriendRequestButton({ username, token }: { username: string; token: string }) {
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<ProfileFriendshipStatus | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    getProfileFriendshipStatusApi(username, token, signal).then(
      (result) => { if (!signal.aborted) setStatus(result); },
      (err: unknown) => {
        if (!signal.aborted) setError(getApiErrorMessage(err, 'Не удалось проверить статус дружбы.'));
      },
    );
    return () => controller.abort();
  }, [username, token, attempt]);

  const reloadStatus = () => {
    setError('');
    setStatus(null);
    setAttempt((previous) => previous + 1);
  };

  const send = async () => {
    if (request.current || status !== 'none') return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError('');
    try {
      await sendFriendRequestApi(username, token, controller.signal);
      if (!controller.signal.aborted) setStatus('outgoing');
    } catch (err) {
      if (controller.signal.aborted) return;
      if (isAxiosError(err) && err.response?.status === 409) reloadStatus();
      else setError(getApiErrorMessage(err, 'Не удалось отправить заявку.'));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  };

  return (
    <div className={styles.friendRequest}>
      {status === 'accepted' && <span>У вас в друзьях</span>}
      {status === 'outgoing' && <span role="status">Заявка отправлена</span>}
      {status === 'incoming' && <span>Входящая заявка</span>}
      {status === 'none' && (
        <button type="button" className={styles.friendBtn} onClick={send} disabled={pending}>
          {pending ? 'Отправляем…' : 'Добавить в друзья'}
        </button>
      )}
      {status === null && !error && <span role="status">Проверяем статус дружбы…</span>}
      {status === null && error && (
        <button type="button" className={styles.friendBtn} onClick={reloadStatus}>Повторить</button>
      )}
      {error && <p role="alert" className={styles.friendError}>{error}</p>}
    </div>
  );
}

export function Profile() {
  const { username } = useParams<{ username: string }>();
  const { user, accessToken } = useAuth();

  if (!username) return <ErrorState message="Профиль не найден." />;
  return (
    <ProfileView
      key={JSON.stringify([username, accessToken])}
      username={username}
      token={accessToken}
      isOwnProfile={user?.username === username}
    />
  );
}
