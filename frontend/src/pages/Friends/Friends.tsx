import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { decideFriendRequestApi, getFriendsApi, getIncomingRequestsApi, removeFriendApi, searchUsersApi } from '../../api/friends';
import type { FriendUser } from '../../api/friends';
import { getApiErrorMessage } from '../../api/errors';
import { Spinner } from '../../components/Spinner/Spinner';
import { EmptyState } from '../../components/EmptyState/EmptyState';
import { ErrorState } from '../../components/ErrorState/ErrorState';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import styles from './Friends.module.css';
import { Avatar } from '../../components/Avatar/Avatar';

type FriendsTab = 'friends' | 'requests' | 'search';

function FriendLink({ user }: { user: Pick<FriendUser, 'username' | 'avatar_url'> }) {
  return (
    <Link className={styles.userInfo} to={`/profile/${encodeURIComponent(user.username)}`}>
      <Avatar src={user.avatar_url} name={user.username} className={styles.avatar} size={44} />
      <span className={styles.displayName}>@{user.username}</span>
    </Link>
  );
}

function UserSearch({ token }: { token: string }) {
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Awaited<ReturnType<typeof searchUsersApi>> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [inputError, setInputError] = useState('');

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    searchUsersApi(query, page, token, controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        if (page > Math.max(1, data.total_pages)) {
          setPage(Math.max(1, data.total_pages));
          return;
        }
        setResult(data);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setError(getApiErrorMessage(error, 'Не удалось найти пользователей.'));
      },
    ).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [query, page, token, attempt]);

  const search = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = input.trim().replace(/^@/, '').trim();
    if ([...value].length > 20) {
      setInputError('Введите не более 20 символов ника.');
      return;
    }
    setInputError('');
    setInput(value);
    setQuery(value);
    setPage(1);
    setResult(null);
    setError('');
    setLoading(Boolean(value));
    setAttempt((previous) => previous + 1);
  };

  return (
    <section className={styles.searchSection} aria-label="Поиск пользователей">
      <form className={styles.searchForm} onSubmit={search}>
        <input
          type="search"
          aria-label="Поиск по нику"
          placeholder="Ник пользователя или его часть"
          className={styles.searchInput}
          aria-invalid={Boolean(inputError)}
          aria-describedby={inputError ? 'friends-search-error' : undefined}
          value={input}
          onChange={(event) => {
            setInput(event.target.value);
            setInputError('');
          }}
        />
        <button type="submit" className={styles.primaryBtn} disabled={loading}>Найти</button>
      </form>
      {inputError && <p id="friends-search-error" role="alert" className={styles.error}>{inputError}</p>}
      {!query ? (
        <EmptyState message="Введите ник, чтобы найти пользователя и открыть его профиль" />
      ) : loading ? (
        <Spinner />
      ) : error ? (
        <ErrorState message={error} onRetry={() => setAttempt((previous) => previous + 1)} />
      ) : !result?.results.length ? (
        <EmptyState message="Пользователи не найдены" />
      ) : (
        <>
          <div className={styles.list}>
            {result.results.map((user) => (
              <div key={user.username} className={styles.userCard}>
                <FriendLink user={user} />
                <Link className={styles.outlineBtn} to={`/profile/${encodeURIComponent(user.username)}`}>Открыть профиль</Link>
              </div>
            ))}
          </div>
          {result.total_pages > 1 && (
            <nav className={styles.pagination} aria-label="Страницы поиска пользователей">
              <button type="button" className={styles.outlineBtn} disabled={page === 1} onClick={() => setPage(page - 1)}>Назад</button>
              <span>{page} из {result.total_pages}</span>
              <button type="button" className={styles.outlineBtn} disabled={page >= result.total_pages} onClick={() => setPage(page + 1)}>Далее</button>
            </nav>
          )}
        </>
      )}
    </section>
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
    if (activeTab === 'search') return;
    const controller = new AbortController();
    const { signal } = controller;

    function loadList<T extends { total_pages: number }>(
      request: Promise<T>,
      isActive: boolean,
      setResult: (result: T | null) => void,
      errorMessage: string,
    ) {
      request.then(
        (result) => {
          if (signal.aborted) return;
          const lastPage = Math.max(1, result.total_pages);
          if (isActive && page > lastPage) {
            setPage(lastPage);
            return;
          }
          setResult(result);
          if (isActive) setLoading(false);
        },
        (err: unknown) => {
          if (signal.aborted) return;
          setResult(null);
          if (!isActive) return;
          setError(getApiErrorMessage(err, errorMessage));
          setLoading(false);
        },
      );
    }

    loadList(
      getFriendsApi(activeTab === 'friends' ? page : 1, token, signal),
      activeTab === 'friends',
      setFriends,
      'Не удалось загрузить список друзей.',
    );
    loadList(
      getIncomingRequestsApi(activeTab === 'requests' ? page : 1, token, signal),
      activeTab === 'requests',
      setRequests,
      'Не удалось загрузить входящие заявки.',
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
        <button
          type="button"
          className={`${styles.tabBtn} ${activeTab === 'search' ? styles.activeTab : ''}`}
          aria-pressed={activeTab === 'search'}
          disabled={pending}
          onClick={() => selectTab('search')}
        >
          Найти друзей
        </button>
      </div>

      {actionError && <p role="alert" className={styles.error}>{actionError}</p>}
      {activeTab === 'search' ? (
        <UserSearch token={token} />
      ) : loading ? (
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
      {activeTab !== 'search' && !loading && !error && totalPages > 1 && (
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
