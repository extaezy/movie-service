import React, { useState, useEffect, useRef } from 'react';
import { isAxiosError } from 'axios';
import { Link, useLocation, useNavigate, useNavigationType, useParams } from 'react-router-dom';
import { Spinner } from '../../components/Spinner/Spinner';
import { ErrorState } from '../../components/ErrorState/ErrorState';
import { MovieCard } from '../../components/MovieCard/MovieCard';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { getApiErrorMessage } from '../../api/errors';
import {
  createMovieReviewApi,
  getMovieDetailApi,
  getMovieRatingApi,
  openTmdbMovieApi,
  removeMovieReviewApi,
  updateMovieRatingApi,
  updateMovieReviewApi,
} from '../../api/movieDetail';
import { getSimilarMoviesApi, getTmdbPosterUrl } from '../../api/movies';
import { findProfileMovieReviewApi } from '../../api/profile';
import type { TmdbMovie } from '../../api/movies';
import type { MovieDetail, Review } from '../../api/movieDetail';
import { MovieListButtons } from './MovieListButtons';
import { CriticReviewList } from './CriticReviewList';
import { UserReviewList } from './UserReviewList';
import styles from './Movie.module.css';

interface MoviePageProps {
  source?: 'catalog' | 'tmdb';
}

interface MoviePageNavigationState {
  openedMovie?: MovieDetail;
}

type SavedReview = Pick<Review, 'id' | 'text' | 'is_spoiler'>;
type ReviewAction = 'save' | 'delete';
type PersonalReview = { movieId: string; token: string } & ({ review: SavedReview | null } | { error: string });
type PersonalRating = { movieId: string; token: string } & ({ score: number | null } | { error: string });
type MoviePageTab = 'overview' | 'recommended';

const releaseDateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeZone: 'UTC' });
const ratingFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });

export const MoviePage: React.FC<MoviePageProps> = ({ source = 'catalog' }) => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const openedMovie = navigationType === 'REPLACE'
    ? (location.state as MoviePageNavigationState | null)?.openedMovie
    : undefined;
  const [movie, setMovie] = useState<MovieDetail | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [personalRating, setPersonalRating] = useState<PersonalRating | null>(null);
  const [ratingReadAttempt, setRatingReadAttempt] = useState(0);
  const [ratingPending, setRatingPending] = useState(false);
  const [ratingError, setRatingError] = useState('');
  const ratingSubmission = useRef<AbortController | null>(null);

  const [activeTab, setActiveTab] = useState<MoviePageTab>('overview');
  const [recommendationsOpened, setRecommendationsOpened] = useState(false);
  const [recommended, setRecommended] = useState<TmdbMovie[] | null>(null);
  const [recommendationError, setRecommendationError] = useState('');
  const [recommendationAttempt, setRecommendationAttempt] = useState(0);

  const [personalReview, setPersonalReview] = useState<PersonalReview | null>(null);
  const [reviewReadAttempt, setReviewReadAttempt] = useState(0);
  const [reviewText, setReviewText] = useState<string>('');
  const [isSpoiler, setIsSpoiler] = useState<boolean>(false);
  const [isEditingReview, setIsEditingReview] = useState<boolean>(false);
  const [pendingReviewAction, setPendingReviewAction] = useState<ReviewAction | null>(null);
  const [reviewError, setReviewError] = useState('');
  const [reviewRevision, setReviewRevision] = useState(0);
  const reviewSubmission = useRef<AbortController | null>(null);

  const { user, accessToken } = useAuth();
  const { showToast } = useToast();

  const fetchMovie = () => setAttempt((previous) => previous + 1);

  useEffect(() => {
    setLoading(true);
    setNotFound(false);
    setError('');
    setMovie(null);
    setActiveTab('overview');
    setRecommendationsOpened(false);
    setRecommended(null);
    setRecommendationError('');

    if (!id || !/^\d+$/.test(id) || Number(id) < 1 || Number(id) > 2147483647) {
      setNotFound(true);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const handleError = (requestError: unknown) => {
      if (signal.aborted) return;
      if (isAxiosError(requestError) && requestError.response?.status === 404) {
        setNotFound(true);
      } else {
        setError(getApiErrorMessage(requestError, 'Не удалось загрузить фильм.'));
      }
      setLoading(false);
    };

    if (source === 'tmdb') {
      openTmdbMovieApi(id, signal)
        .then((data) => {
          if (!signal.aborted) {
            setAttempt(0);
            navigate(`/movies/${data.id}`, { replace: true, state: { openedMovie: data } });
          }
        })
        .catch(handleError);
    } else {
      const request = attempt === 0 && openedMovie?.id === String(Number(id))
        ? Promise.resolve(openedMovie)
        : getMovieDetailApi(id, signal);
      request.then((data) => {
        if (signal.aborted) return;
        setMovie(data);
        setLoading(false);
      }).catch(handleError);
    }
    return () => controller.abort();
  }, [id, source, navigate, attempt, openedMovie]);

  const recommendationMovieId = source === 'catalog' && recommendationsOpened ? movie?.id : undefined;

  useEffect(() => {
    if (!recommendationMovieId) return;

    const controller = new AbortController();
    const { signal } = controller;
    getSimilarMoviesApi(recommendationMovieId, signal).then(
      (movies) => { if (!signal.aborted) setRecommended(movies); },
      (err: unknown) => {
        if (!signal.aborted) {
          setRecommendationError(getApiErrorMessage(err, 'Не удалось загрузить рекомендованные фильмы.'));
        }
      },
    );
    return () => controller.abort();
  }, [recommendationMovieId, recommendationAttempt]);

  useEffect(() => {
    setPersonalRating(null);
    setRatingPending(false);
    setRatingError('');
    return () => {
      ratingSubmission.current?.abort();
      ratingSubmission.current = null;
    };
  }, [id, source, accessToken, attempt]);

  const savedMovieId = source === 'catalog' && movie?.id === String(Number(id)) ? movie.id : undefined;
  const currentRating = personalRating?.movieId === savedMovieId && personalRating?.token === accessToken
    ? personalRating
    : null;
  const ratingLoaded = currentRating !== null && 'score' in currentRating;
  const ratingLoading = Boolean(savedMovieId && accessToken && !currentRating);
  const ratingReadError = currentRating && 'error' in currentRating ? currentRating.error : '';

  useEffect(() => {
    if (!savedMovieId || !accessToken) return;
    const controller = new AbortController();
    const { signal } = controller;
    getMovieRatingApi(savedMovieId, accessToken, signal).then(
      (score) => {
        if (!signal.aborted) setPersonalRating({ movieId: savedMovieId, token: accessToken, score });
      },
      (err: unknown) => {
        if (signal.aborted) return;
        setPersonalRating({
          movieId: savedMovieId,
          token: accessToken,
          error: getApiErrorMessage(err, 'Не удалось загрузить вашу оценку.'),
        });
      },
    );
    return () => controller.abort();
  }, [savedMovieId, accessToken, ratingReadAttempt]);

  const handleRate = async (rating: number | null) => {
    if (!movie || !accessToken || !ratingLoaded || ratingSubmission.current) return;
    const movieId = movie.id;
    const submission = new AbortController();
    const { signal } = submission;
    ratingSubmission.current = submission;
    setRatingPending(true);
    setRatingError('');

    try {
      const score = await updateMovieRatingApi(movieId, rating, accessToken, signal);
      if (signal.aborted) return;

      setPersonalRating({ movieId, token: accessToken, score });
      showToast(score === null ? 'Оценка удалена' : `Оценка ${score} сохранена`);

      try {
        const { average_rating, ratings_count } = await getMovieDetailApi(movieId, signal);
        if (!signal.aborted) {
          setMovie((previous) => previous?.id === movieId
            ? { ...previous, average_rating, ratings_count }
            : previous);
        }
      } catch {
        if (!signal.aborted) {
          setRatingError('Не удалось обновить общий рейтинг. Обновите страницу, чтобы увидеть актуальные данные.');
        }
      }
    } catch (requestError) {
      if (!signal.aborted) {
        const fallback = rating === null ? 'Не удалось удалить оценку.' : 'Не удалось сохранить оценку.';
        setRatingError(getApiErrorMessage(requestError, fallback));
      }
    } finally {
      if (ratingSubmission.current === submission) {
        ratingSubmission.current = null;
        setRatingPending(false);
      }
    }
  };

  const reviewUsername = user?.username;
  const currentReview = personalReview?.movieId === savedMovieId && personalReview?.token === accessToken
    ? personalReview
    : null;
  const reviewLoaded = currentReview !== null && 'review' in currentReview;
  const ownReview = reviewLoaded ? currentReview.review : null;
  const reviewLoading = Boolean(accessToken && savedMovieId && !currentReview);
  const reviewReadError = currentReview && 'error' in currentReview ? currentReview.error : '';
  const editingReview = isEditingReview ? ownReview : null;
  const unchangedReview = editingReview?.text === reviewText && editingReview?.is_spoiler === isSpoiler;

  useEffect(() => {
    setPersonalReview(null);
    setReviewText('');
    setIsSpoiler(false);
    setIsEditingReview(false);
    setPendingReviewAction(null);
    setReviewError('');

    if (!savedMovieId || !reviewUsername || !accessToken) return;

    const controller = new AbortController();
    const { signal } = controller;
    findProfileMovieReviewApi(reviewUsername, Number(savedMovieId), accessToken, signal).then(
      (review) => {
        if (signal.aborted) return;
        setPersonalReview({
          movieId: savedMovieId,
          token: accessToken,
          review: review && { id: String(review.id), text: review.text, is_spoiler: review.contains_spoilers },
        });
      },
      (err: unknown) => {
        if (signal.aborted) return;
        setPersonalReview({
          movieId: savedMovieId,
          token: accessToken,
          error: getApiErrorMessage(err, 'Не удалось загрузить вашу рецензию.'),
        });
      },
    );

    return () => {
      controller.abort();
      reviewSubmission.current?.abort();
      reviewSubmission.current = null;
    };
  }, [savedMovieId, reviewUsername, accessToken, reviewReadAttempt]);

  const handleEditReview = () => {
    if (!ownReview) return;
    setReviewText(ownReview.text);
    setIsSpoiler(ownReview.is_spoiler);
    setReviewError('');
    setIsEditingReview(true);
  };

  const mutateReview = async (
    action: ReviewAction,
    mutate: (token: string, signal: AbortSignal) => Promise<SavedReview | null>,
  ) => {
    if (!savedMovieId || !accessToken || !reviewLoaded || reviewSubmission.current) return;
    const submission = new AbortController();
    reviewSubmission.current = submission;
    setPendingReviewAction(action);
    setReviewError('');

    try {
      const saved = await mutate(accessToken, submission.signal);
      if (submission.signal.aborted) return;

      setPersonalReview({ movieId: savedMovieId, token: accessToken, review: saved });
      setReviewText(saved?.text ?? '');
      setIsSpoiler(saved?.is_spoiler ?? false);
      setIsEditingReview(false);
      setReviewRevision((revision) => revision + 1);
      showToast(action === 'save' ? 'Рецензия сохранена' : 'Рецензия удалена');
    } catch (requestError) {
      if (!submission.signal.aborted) {
        const fallback = action === 'save' ? 'Не удалось сохранить рецензию.' : 'Не удалось удалить рецензию.';
        setReviewError(getApiErrorMessage(requestError, fallback));
      }
    } finally {
      if (reviewSubmission.current === submission) {
        reviewSubmission.current = null;
        setPendingReviewAction(null);
      }
    }
  };


  const handleSaveReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!movie || !reviewText.trim() || unchangedReview) return;

    const draft = { text: reviewText, contains_spoilers: isSpoiler };
    const changes: Partial<typeof draft> = {};
    if (editingReview?.text !== draft.text) changes.text = draft.text;
    if (editingReview?.is_spoiler !== draft.contains_spoilers) changes.contains_spoilers = draft.contains_spoilers;

    await mutateReview('save', async (token, signal) => {
      const saved = editingReview
        ? await updateMovieReviewApi(editingReview.id, changes, token, signal)
        : await createMovieReviewApi(movie.id, draft, token, signal);
      return { id: String(saved.id), text: saved.text, is_spoiler: saved.contains_spoilers };
    });
  };

  const handleDeleteReview = async () => {
    if (!ownReview) return;

    await mutateReview('delete', async (token, signal) => {
      await removeMovieReviewApi(ownReview.id, token, signal);
      return null;
    });
  };

  if (loading) return <Spinner />;
  if (notFound) return <ErrorState message="Фильм не найден" />;
  if (!movie) return <ErrorState message={error} onRetry={fetchMovie} />;

  const releaseDate = movie.release_date ? releaseDateFormat.format(new Date(movie.release_date)) : movie.year;
  const genres = movie.catalog_genres ?? (movie.genres ?? []).map((name) => ({ id: undefined, name }));
  const reviewFieldsDisabled = !reviewLoaded || pendingReviewAction !== null;
  const selectedRating = ratingLoaded ? currentRating.score : null;
  const ratingDisabled = ratingPending || !accessToken || !ratingLoaded;

  return (
    <div className={styles.page}>
      {/* Hero-блок с замыленным постером на фоне */}
      <section className={styles.hero}>
        {(movie.backdrop_url || movie.poster_url) && (
          <div
            className={styles.heroBackdrop}
            style={{ backgroundImage: `url(${movie.backdrop_url || movie.poster_url})` }}
            aria-hidden="true"
          />
        )}
        <div className={styles.heroGradient} aria-hidden="true" />

        <div className={styles.heroInner}>
          <Link to="/" className={styles.backLink}>‹ Каталог</Link>
          <div className={styles.heroMain}>
            <div className={styles.posterCard}>
              {movie.poster_url && (
                <img
                  key={movie.poster_url}
                  src={movie.poster_url}
                  alt={movie.title}
                  className={styles.poster}
                  onError={(event) => { event.currentTarget.hidden = true; }}
                />
              )}
            </div>
            <div className={styles.heroInfo}>
              <h1 className={styles.title}>{movie.title}</h1>
              <div className={styles.metaLine}>
                {releaseDate && <span className={styles.year}>{releaseDate}</span>}
                {movie.duration && <span className={styles.duration}>{movie.duration} мин.</span>}
              </div>
              <div className={styles.genres}>
                {genres.map(({ id: genreId, name }) => (
                  <span key={genreId ?? name} className={styles.genreTag}>{name}</span>
                ))}
              </div>
              <p className={styles.description}>{movie.description || 'Описание отсутствует.'}</p>
              <div className={styles.ratingsGrid}>
                <div className={styles.ratingBlock}>
                  <span className={`${styles.ratingValue} ${styles.kpColor}`}>
                    {movie.tmdb_vote_average == null
                      ? '—'
                      : ratingFormat.format(movie.tmdb_vote_average)}
                  </span>
                  <span className={styles.ratingLabel}>
                    TMDB {movie.tmdb_vote_count ? `(${movie.tmdb_vote_count})` : ''}
                  </span>
                </div>
                <div className={styles.ratingBlock}>
                  <span className={`${styles.ratingValue} ${styles.localRatingValue}`}>
                    {movie.average_rating == null
                      ? '—'
                      : ratingFormat.format(movie.average_rating)}
                  </span>
                  <span className={styles.ratingLabel}>
                    MOVIE SERVICE {movie.ratings_count ? `(${movie.ratings_count})` : ''}
                  </span>
                </div>
                {accessToken && (
                  <div className={styles.ratingBlock}>
                    <span className={styles.ratingValue}>{selectedRating ?? '—'}</span>
                    <span className={styles.ratingLabel}>МОЯ ОЦЕНКА</span>
                  </div>
                )}
              </div>

              {/* Блок добавления в список */}
              <MovieListButtons
                key={`${movie.id}:${user?.username ?? ''}:${accessToken ?? ''}`}
                movieId={movie.id}
                username={user?.username}
                accessToken={accessToken}
              />
            </div>
          </div>
        </div>
      </section>

      <div className={styles.container}>
        {/* Вкладки под шапкой фильма */}
        <div className={styles.pageTabs} role="tablist" aria-label="Разделы страницы фильма">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'overview'}
            className={`${styles.pageTabBtn} ${activeTab === 'overview' ? styles.pageTabActive : ''}`}
            onClick={() => setActiveTab('overview')}
          >
            ОЦЕНКИ И РЕЦЕНЗИИ
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'recommended'}
            className={`${styles.pageTabBtn} ${activeTab === 'recommended' ? styles.pageTabActive : ''}`}
            onClick={() => {
              setActiveTab('recommended');
              setRecommendationsOpened(true);
            }}
          >
            РЕКОМЕНДОВАННЫЕ ФИЛЬМЫ
            {recommended && recommended.length > 0 && (
              <span className={styles.tabCountBadge}>{recommended.length}</span>
            )}
          </button>
        </div>

        {activeTab === 'recommended' ? (
          <section className={styles.recommendedSection}>
            {recommendationError ? (
              <ErrorState
                message={recommendationError}
                onRetry={() => {
                  setRecommendationError('');
                  setRecommendationAttempt((previous) => previous + 1);
                }}
              />
            ) : recommended === null ? (
              <Spinner />
            ) : recommended && recommended.length > 0 ? (
              <div className={styles.recommendedGrid}>
                {recommended.map((item) => (
                  <MovieCard
                    key={item.tmdb_id}
                    movie={{
                      id: String(item.tmdb_id),
                      title: item.title,
                      poster_url: getTmdbPosterUrl(item.poster_path),
                      year: item.release_date ? Number(item.release_date.slice(0, 4)) : undefined,
                    }}
                    to={`/movies/tmdb/${item.tmdb_id}`}
                  />
                ))}
              </div>
            ) : (
              <div className={styles.card}>
                <p className={styles.emptyText}>Рекомендованные фильмы пока не найдены.</p>
              </div>
            )}
          </section>
        ) : (
          <div className={styles.contentGrid}>
            {/* Левая колонка: Оценка и Своя рецензия */}
            <div className={styles.leftColumn}>
              {/* Блок "Моя оценка" */}
              <div className={styles.card} aria-busy={ratingLoading || ratingPending}>
                <h3 className={styles.cardTitle}>Моя оценка</h3>
                <div className={styles.scoreButtons}>
                  {Array.from({ length: 10 }, (_, i) => i + 1).map((num) => (
                    <button
                      key={num}
                      type="button"
                      className={`${styles.scoreBtn} ${selectedRating === num ? styles.scoreBtnActive : ''}`}
                      aria-pressed={selectedRating === num}
                      disabled={ratingDisabled}
                      onClick={() => handleRate(num)}
                    >
                      {num}
                    </button>
                  ))}
                </div>
                {selectedRating != null && (
                  <button
                    type="button"
                    className={styles.clearScoreBtn}
                    disabled={ratingDisabled}
                    onClick={() => handleRate(null)}
                  >
                    Удалить оценку
                  </button>
                )}
                {!accessToken && (
                  <Link to="/login" className={styles.actionBtn}>Войти, чтобы поставить оценку</Link>
                )}
                {ratingPending && <p role="status">Обновляем оценку…</p>}
                {ratingLoading && <p role="status">Загружаем вашу оценку…</p>}
                {ratingReadError && (
                  <ErrorState
                    message={ratingReadError}
                    onRetry={() => {
                      setPersonalRating(null);
                      setRatingReadAttempt((previous) => previous + 1);
                    }}
                  />
                )}
                {ratingError && <p className={styles.reviewError} role="alert">{ratingError}</p>}
              </div>

              {/* Блок "Моя рецензия" */}
              <div className={styles.card}>
                <h3 className={styles.cardTitle}>Моя рецензия</h3>
                {reviewLoading ? (
                  <p role="status">Загружаем вашу рецензию…</p>
                ) : reviewReadError ? (
                  <ErrorState
                    message={reviewReadError}
                    onRetry={() => {
                      setPersonalReview(null);
                      setReviewReadAttempt((previous) => previous + 1);
                    }}
                  />
                ) : ownReview && !isEditingReview ? (
                  <div className={styles.myReviewView} aria-busy={pendingReviewAction === 'delete'}>
                    <p className={styles.reviewText}>{ownReview.text}</p>
                    {ownReview.is_spoiler && <span className={styles.spoilerTag}>Содержит спойлеры</span>}
                    <div className={styles.reviewActions}>
                      <button
                        type="button"
                        className={styles.actionBtn}
                        disabled={reviewFieldsDisabled}
                        onClick={handleEditReview}
                      >
                        Редактировать
                      </button>
                      <button
                        type="button"
                        className={`${styles.actionBtn} ${styles.danger}`}
                        disabled={reviewFieldsDisabled}
                        onClick={handleDeleteReview}
                      >
                        {pendingReviewAction === 'delete' ? 'Удаляем…' : 'Удалить'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <form onSubmit={handleSaveReview} className={styles.reviewForm} autoComplete="off" aria-busy={pendingReviewAction === 'save'}>
                    <textarea
                      className={styles.textarea}
                      placeholder="Напишите вашу рецензию..."
                      value={reviewText}
                      onChange={(e) => setReviewText(e.target.value)}
                      rows={4}
                      disabled={reviewFieldsDisabled}
                    />
                    <label className={styles.checkboxLabel}>
                      <input
                        type="checkbox"
                        checked={isSpoiler}
                        disabled={reviewFieldsDisabled}
                        onChange={(e) => setIsSpoiler(e.target.checked)}
                      />
                      Содержит спойлеры
                    </label>
                    <div className={styles.formButtons}>
                      <button
                        type="submit"
                        className={styles.saveBtn}
                        disabled={reviewFieldsDisabled || !reviewText.trim() || unchangedReview}
                      >
                        {pendingReviewAction === 'save' ? 'Сохраняем…' : 'Сохранить'}
                      </button>
                      {ownReview && (
                        <button
                          type="button"
                          className={styles.cancelBtn}
                          disabled={reviewFieldsDisabled}
                          onClick={() => {
                            setIsEditingReview(false);
                            setReviewError('');
                          }}
                        >
                          Отмена
                        </button>
                      )}
                    </div>
                    {!accessToken && (
                      <Link to="/login" className={styles.actionBtn}>Войти, чтобы написать рецензию</Link>
                    )}
                  </form>
                )}
                {reviewError && <p className={styles.reviewError} role="alert">{reviewError}</p>}
              </div>
            </div>

            {/* Правая колонка: Рецензии других и Рецензии критиков */}
            <div className={styles.rightColumn}>
              {/* Рецензии других пользователей */}
              <UserReviewList
                key={`${source}:${movie.id}:${reviewRevision}`}
                movieId={movie.id}
                currentUsername={user?.username}
              />

              {/* Рецензии критиков */}
              <CriticReviewList
                key={`${source}:${movie.id}`}
                movieId={movie.id}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
