import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { decideFriendRequestApi, getFriendsApi, getIncomingRequestsApi, removeFriendApi } from '../../api/friends';
import type { FriendUser } from '../../api/friends';
import { getApiErrorMessage } from '../../api/errors';
import { Spinner } from '../../components/Spinner/Spinner';
import { EmptyState } from '../../components/EmptyState/EmptyState';
import { ErrorState } from '../../components/ErrorState/ErrorState';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import styles from './Friends.module.css';

type FriendsTab = 'friends' | 'requests';

function FriendLink({ user }: { user: FriendUser }) {
  return (
    <Link className={styles.userInfo} to={`/profile/${encodeURIComponent(user.username)}`}>
      {user.avatar_url ? <img className={styles.avatar} src={user.avatar_url} alt="" /> : <span className={styles.avatar} />}
      <span className={styles.displayName}>@{user.username}</span>
    </Link>
  );
}

function FriendsView({ token }: { token: string }) {
  const [activeTab, setActiveTab] = useState<FriendsTab>('friends');
  const [page, setPage] = useState(1);
  const [friends, setFriends] = useState<Awaited<ReturnType<typeof getFriendsApi>> | null>(null);
  const [requests, setRequests] = useState<Awaited<ReturnType<typeof getIncomingRequestsApi>> | null>(null);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [pending, setPending] = useState(false);
  const mutation = useRef<AbortController | null>(null);
  const { showToast } = useToast();

  useEffect(() => () => mutation.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all([
      getFriendsApi(activeTab === 'friends' ? page : 1, token, signal),
      getIncomingRequestsApi(activeTab === 'requests' ? page : 1, token, signal),
    ]).then(
      ([friendPage, requestPage]) => {
        if (signal.aborted) return;
        const activePage = activeTab === 'friends' ? friendPage : requestPage;
        if (page > Math.max(1, activePage.total_pages)) {
          setPage(Math.max(1, activePage.total_pages));
          return;
        }
        setFriends(friendPage);
        setRequests(requestPage);
        setLoading(false);
      },
      (err: unknown) => {
        if (signal.aborted) return;
        setError(getApiErrorMessage(err, 'Не удалось загрузить друзей и заявки.'));
        setLoading(false);
      },
    );
    return () => controller.abort();
  }, [activeTab, page, revision, token]);

  const reload = () => {
    setError('');
    setLoading(true);
    setRevision((previous) => previous + 1);
  };

  const selectTab = (tab: FriendsTab) => {
    if (tab === activeTab) return;
    setLoading(true);
    setError('');
    setActionError('');
    setActiveTab(tab);
    setPage(1);
  };

  const changePage = (nextPage: number) => {
    setLoading(true);
    setActionError('');
    setPage(nextPage);
  };

  const runAction = async (action: (signal: AbortSignal) => Promise<void>, success: string, failure: string) => {
    if (mutation.current) return;
    const controller = new AbortController();
    mutation.current = controller;
    setPending(true);
    setActionError('');
    try {
      await action(controller.signal);
      if (controller.signal.aborted) return;
      showToast(success);
      reload();
    } catch (err) {
      if (!controller.signal.aborted) setActionError(getApiErrorMessage(err, failure));
    } finally {
      mutation.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  };

  const totalPages = (activeTab === 'friends' ? friends : requests)?.total_pages ?? 0;

  return (
    <div className={styles.container}>
      {/* Табы */}
      <div className={styles.tabsBar}>
        <button
          type="button"
          className={`${styles.tabBtn} ${activeTab === 'friends' ? styles.activeTab : ''}`}
          aria-pressed={activeTab === 'friends'}
          disabled={pending}
          onClick={() => selectTab('friends')}
        >
          Мои друзья{friends && ` (${friends.total_results})`}
        </button>
        <button
          type="button"
          className={`${styles.tabBtn} ${activeTab === 'requests' ? styles.activeTab : ''}`}
          aria-pressed={activeTab === 'requests'}
          disabled={pending}
          onClick={() => selectTab('requests')}
        >
          Входящие заявки{requests && ` (${requests.total_results})`}
        </button>
      </div>

      {actionError && <p role="alert" className={styles.error}>{actionError}</p>}
      {loading ? (
        <Spinner />
      ) : error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : activeTab === 'friends' ? (
        !friends?.results.length ? <EmptyState message="У вас пока нет друзей" /> : (
          <div className={styles.list}>
            {friends.results.map((friend) => (
              <div key={friend.id} className={styles.userCard}>
                <FriendLink user={friend} />
                <button type="button" className={styles.outlineBtn} disabled={pending} onClick={() =>
                  runAction((signal) => removeFriendApi(friend.id, token, signal), 'Пользователь удалён из друзей', 'Не удалось удалить из друзей.')
                }>
                  Удалить из друзей
                </button>
              </div>
            ))}
          </div>
        )
      ) : !requests?.results.length ? (
        <EmptyState message="Нет входящих заявок" />
      ) : (
        <div className={styles.list}>
          {requests.results.map((request) => (
            <div key={request.id} className={styles.userCard}>
              <FriendLink user={request.sender} />
              <div className={styles.actions}>
                <button type="button" className={styles.primaryBtn} disabled={pending} onClick={() =>
                  runAction((signal) => decideFriendRequestApi(request.id, 'accept', token, signal), 'Заявка принята', 'Не удалось принять заявку.')
                }>
                  Принять
                </button>
                <button type="button" className={styles.outlineBtn} disabled={pending} onClick={() =>
                  runAction((signal) => decideFriendRequestApi(request.id, 'reject', token, signal), 'Заявка отклонена', 'Не удалось отклонить заявку.')
                }>
                  Отклонить
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {!loading && !error && totalPages > 1 && (
        <nav className={styles.pagination} aria-label="Страницы списка">
          <button type="button" className={styles.outlineBtn} disabled={pending || page === 1} onClick={() => changePage(page - 1)}>Назад</button>
          <span>{page} из {totalPages}</span>
          <button type="button" className={styles.outlineBtn} disabled={pending || page >= totalPages} onClick={() => changePage(page + 1)}>Далее</button>
        </nav>
      )}
    </div>
  );
}

export function Friends() {
  const { accessToken } = useAuth();
  if (!accessToken) return <ErrorState message="Войдите, чтобы открыть список друзей." />;
  return <FriendsView key={accessToken} token={accessToken} />;
}
