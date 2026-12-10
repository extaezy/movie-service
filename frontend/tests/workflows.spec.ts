import { Buffer } from 'node:buffer';
import { expect, test } from '@playwright/test';
import type { Page, Route } from '@playwright/test';

type Handler = (route: Route, url: URL) => Promise<void>;
const tokenKey = 'movie_service_access_token';
const viewer = { id: 'viewer-id', username: 'reviewer', email: 'reviewer@example.com', role: 'user' };
const profile = { id: viewer.id, username: viewer.username, display_name: 'Reviewer', is_private: false };
const genre = { id: 8, tmdb_id: 18, name: 'Драма' };

function movie(id: number) {
  return {
    id,
    tmdb_id: 100 + id,
    title: `Фильм ${id}`,
    release_date: '2020-04-08',
    poster_path: null,
    overview: 'Описание',
    runtime: 120,
    genres: [genre],
  };
}

function resultPage<T>(results: T[], page = 1, total = results.length, size = 10) {
  return { page, page_size: size, total_results: total, total_pages: Math.ceil(total / size), results };
}

function mockAccessToken(userId: string, sessionId: string, issuedAt: number) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const claims = { sub: userId, sid: sessionId, iat: issuedAt, exp: issuedAt + 1800 };
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${header}.${payload}.mock-signature`;
}

const respond = (json: unknown, status = 200): Handler => (route) => route.fulfill({ json, status });
const incoming = (url: URL) => Number(url.searchParams.get('page') ?? '1');

async function stubApi(page: Page, handlers: Record<string, Handler>) {
  const defaults: Record<string, Handler> = {
    'POST /auth/refresh': respond({ detail: 'Необходимо войти в аккаунт' }, 401),
    'GET /auth/me': respond(viewer),
    'GET /users/reviewer': respond(profile),
    'GET /movies/discover': respond(resultPage([])),
    'GET /movies/genres': respond([genre]),
    'GET /movies/1': respond(movie(1)),
    'GET /movies/1/reviews': respond(resultPage([])),
    'GET /movies/1/critic-reviews': respond(resultPage([])),
  };
  await page.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
    const url = new URL(route.request().url());
    const key = `${route.request().method()} ${url.pathname.slice(4)}`;
    const handler = handlers[key] ?? defaults[key];
    if (!handler) {
      await route.fulfill({ status: 501, json: { detail: `Unexpected request: ${key}` } });
      return;
    }
    await handler(route, url);
  });
}

async function seedSession(page: Page, token: string) {
  await page.addInitScript(({ key, value }) => {
    sessionStorage.setItem(key, value);
  }, { key: tokenKey, value: token });
}

test('FR.AUTH.01 — регистрация проверяет длину пароля в символах Unicode', async ({ page }) => {
  const username = 'new_user';
  const email = 'new_user@example.com';
  const registrations: unknown[] = [];
  await stubApi(page, {
    'POST /auth/register': (route) => {
      registrations.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { username, email } });
    },
  });
  await page.goto('/register');
  await page.getByLabel('Имя пользователя').fill(username);
  await page.getByLabel('Электронная почта').fill(email);

  const passwordInput = page.getByLabel('Пароль', { exact: true });
  const confirmationInput = page.getByLabel('Подтверждение пароля');
  const register = page.getByRole('button', { name: 'Зарегистрироваться' });
  for (const length of [7, 33]) {
    const password = '😀'.repeat(length);
    await passwordInput.fill(password);
    await confirmationInput.fill(password);
    await register.click();
    await expect(page.getByRole('alert')).toHaveText('Пароль должен содержать от 8 до 32 символов.');
  }
  expect(registrations).toHaveLength(0);

  const password = ` ${'😀'.repeat(30)} `;
  await passwordInput.fill(password);
  await confirmationInput.fill(password);
  await register.click();
  await expect(page).toHaveURL(/\/login$/);
  expect(registrations).toEqual([{ username, email, password, password_confirm: password }]);
});

test('FR.AUTH.01 — форма передаёт проверку email серверу', async ({ page }) => {
  const username = 'new_user';
  const email = 'josé@example.com';
  const addresses: string[] = [];
  await stubApi(page, {
    'POST /auth/register': async (route) => {
      const requestEmail = route.request().postDataJSON().email;
      addresses.push(requestEmail);
      if (requestEmail === email) {
        await route.fulfill({ status: 201, json: { username, email } });
        return;
      }
      await route.fulfill({
        status: 422,
        json: { detail: [{ loc: ['body', 'email'], msg: 'Введите корректный адрес электронной почты.', type: 'value_error' }] },
      });
    },
  });
  await page.goto('/register');
  await page.getByLabel('Имя пользователя').fill(username);
  await page.getByLabel('Пароль', { exact: true }).fill('test-password');
  await page.getByLabel('Подтверждение пароля').fill('test-password');

  const emailInput = page.getByLabel('Электронная почта');
  const register = page.getByRole('button', { name: 'Зарегистрироваться' });
  await emailInput.fill('not-an-address');
  await register.click();
  await expect(page.getByRole('alert')).toHaveText('Электронная почта: Введите корректный адрес электронной почты.');

  await emailInput.fill(email);
  await register.click();
  await expect(page).toHaveURL(/\/login$/);
  expect(addresses).toEqual(['not-an-address', email]);
});

test('FR.USER.02 — форма профиля применяет лимиты Unicode на имя и описание', async ({ page }) => {
  const displayName = '😀'.repeat(100);
  const bio = '😀'.repeat(1000);
  const savedChanges: unknown[] = [];

  await seedSession(page, 'viewer-token');
  await stubApi(page, {
    'GET /users/reviewer/movies': respond(resultPage([])),
    'PATCH /users/me/profile': (route) => {
      const changes = route.request().postDataJSON();
      savedChanges.push(changes);
      return route.fulfill({ json: { ...profile, ...changes } });
    },
  });
  await page.goto('/profile/me/edit');

  const nameInput = page.getByLabel('Отображаемое имя');
  const bioInput = page.getByLabel('Описание');
  const save = page.getByRole('button', { name: 'Сохранить', exact: true });
  await nameInput.fill(`${displayName}😀`);
  await expect(nameInput).toHaveValue(`${displayName}😀`);
  await expect(page.getByText('Отображаемое имя должно содержать не более 100 символов.')).toBeVisible();
  await expect(save).toBeDisabled();

  await nameInput.fill(displayName);
  await bioInput.fill(`${bio}😀`);
  await expect(bioInput).toHaveValue(`${bio}😀`);
  await expect(page.getByText('Описание должно содержать не более 1000 символов.')).toBeVisible();
  await expect(save).toBeDisabled();
  expect(savedChanges).toHaveLength(0);

  await bioInput.fill(bio);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page).toHaveURL(/\/profile\/reviewer$/);
  expect(savedChanges).toEqual([{ display_name: displayName, bio }]);
});

test('FR.MOV.09 — каталог восстанавливает фильтры, страницу и прокрутку', async ({ page }) => {
  const movies = Array.from({ length: 20 }, (_, index) => movie(index + 1));
  const queries: string[] = [];
  await stubApi(page, {
    'GET /movies': async (route, url) => {
      queries.push(url.search);
      await route.fulfill({ json: resultPage(movies, incoming(url), 40, 20) });
    },
  });

  await page.goto('/?catalog=local&genre_id=8&year=2020&page=2');
  const card = page.getByText('Фильм 1', { exact: true });
  await expect(card).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Жанр' })).toHaveValue('8');
  await expect(page.getByLabel('Год выпуска')).toHaveValue('2020');
  const scrollOffset = 500;
  await page.evaluate((offset) => new Promise<void>((resolve) => {
    const onScroll = () => {
      if (window.scrollY !== offset) return;
      window.removeEventListener('scroll', onScroll);
      resolve();
    };
    window.addEventListener('scroll', onScroll);
    window.scrollTo({ top: offset, behavior: 'instant' });
  }), scrollOffset);
  await card.evaluate((element) => element.click());
  await expect(page.getByRole('heading', { name: 'Фильм 1' })).toBeVisible();

  await page.goBack();

  await expect(card).toBeVisible();
  await expect(page).toHaveURL(/catalog=local&genre_id=8&year=2020&page=2$/);
  await expect(page.getByRole('combobox', { name: 'Жанр' })).toHaveValue('8');
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(scrollOffset);
  const restored = new URLSearchParams(queries.at(-1));
  expect(restored.get('genre_id')).toBe('8');
  expect(restored.get('year')).toBe('2020');
  expect(restored.get('page')).toBe('2');
});

test('FR.CNT.13 — открывается текст только выбранной рецензии со спойлером', async ({ page }) => {
  const reviews = ['Первый спойлер', 'Второй спойлер', 'Обычная рецензия'].map((text, index) => ({
    id: index + 1,
    movie_id: 1,
    author_username: `author_${index}`,
    text,
    contains_spoilers: index < 2,
    created_at: '2020-04-08T12:00:00Z',
  }));
  await stubApi(page, { 'GET /movies/1/reviews': respond(resultPage(reviews)) });

  await page.goto('/movies/1');
  await expect(page.getByText('Обычная рецензия', { exact: true })).toBeVisible();
  const reveal = page.getByRole('button', { name: 'Показать рецензию со спойлером' });
  await expect(reveal).toHaveCount(2);
  await expect(page.getByText('Первый спойлер', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Второй спойлер', { exact: true })).toHaveCount(0);

  await reveal.first().click();

  await expect(page.getByText('Первый спойлер', { exact: true })).toBeVisible();
  await expect(page.getByText('Второй спойлер', { exact: true })).toHaveCount(0);
  await expect(reveal).toHaveCount(1);
});

const profileReviewTexts = ['Первый спойлер в профиле', 'Второй спойлер в профиле', 'Рецензия без спойлеров'];
const profileReviewResponses = {
  'GET /users/reviewer/movies': respond(resultPage([])),
  'GET /users/reviewer/reviews': respond(resultPage(profileReviewTexts.map((text, index) => ({
    id: index + 1,
    movie_id: index + 1,
    author_username: viewer.username,
    text,
    contains_spoilers: index < 2,
    created_at: '2020-04-08T12:00:00Z',
  })))),
  'GET /movies/2': respond(movie(2)),
  'GET /movies/3': respond(movie(3)),
};

for (const signedIn of [false, true]) {
  const visitor = signedIn ? 'авторизованный посетитель' : 'гость';
  test(`QA-CNT-001, FR.CNT.13 — ${visitor} раскрывает только выбранную рецензию в профиле`, async ({ page }) => {
    const visitorUser = { ...viewer, id: 'visitor-id', username: 'visitor' };
    if (signedIn) await seedSession(page, 'visitor-token');
    await stubApi(page, {
      ...profileReviewResponses,
      'GET /auth/me': respond(visitorUser),
      'GET /users/visitor': respond({ ...profile, id: visitorUser.id, username: visitorUser.username }),
      'GET /friends/status/reviewer': respond({ status: 'none' }),
    });

    await page.goto('/profile/reviewer');
    await page.getByRole('button', { name: 'Рецензии', exact: true }).click();
    const reveal = page.getByRole('button', { name: 'Показать рецензию со спойлером', exact: true });
    await expect(reveal).toHaveCount(2);
    await expect(page.getByText(profileReviewTexts[0], { exact: true })).toHaveCount(0);
    await expect(page.getByText(profileReviewTexts[1], { exact: true })).toHaveCount(0);
    await expect(page.getByText(profileReviewTexts[2], { exact: true })).toBeVisible();

    await reveal.first().click();

    await expect(page.getByText(profileReviewTexts[0], { exact: true })).toBeVisible();
    await expect(page.getByText(profileReviewTexts[1], { exact: true })).toHaveCount(0);
    await expect(reveal).toHaveCount(1);
  });
}

test('QA-CNT-001, FR.CNT.13 — владелец сразу видит свои рецензии со спойлерами в профиле', async ({ page }) => {
  await seedSession(page, 'owner-token');
  await stubApi(page, profileReviewResponses);

  await page.goto('/profile/reviewer');
  await page.getByRole('button', { name: 'Рецензии', exact: true }).click();

  for (const text of profileReviewTexts) {
    await expect(page.getByText(text, { exact: true })).toBeVisible();
  }
  await expect(page.getByText('Спойлер', { exact: true })).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Показать рецензию со спойлером', exact: true })).toHaveCount(0);
});

const viewerMovieResponses = {
  'GET /movies/1/rating': respond({ movie_id: 1, score: null }),
  'GET /users/reviewer/movies': respond(resultPage([])),
};

test('FR.CNT.13 — автор сразу видит свою рецензию со спойлером в публичном списке фильма', async ({ page }) => {
  const ownReview = {
    id: 1, movie_id: 1, author_username: viewer.username, text: 'Моя рецензия со спойлером',
    contains_spoilers: true, created_at: '2020-04-08T12:00:00Z',
  };
  const otherReview = { ...ownReview, id: 2, author_username: 'another_author', text: 'Чужая рецензия со спойлером' };

  await seedSession(page, 'viewer-token');
  await stubApi(page, {
    ...viewerMovieResponses,
    'GET /movies/1/reviews': respond(resultPage([ownReview, otherReview])),
    'GET /users/reviewer/reviews': respond(resultPage([ownReview])),
  });

  await page.goto('/movies/1');
  const publicReviews = page.getByRole('region', { name: 'Рецензии пользователей' });
  await expect(publicReviews.getByText(ownReview.text, { exact: true })).toBeVisible();
  await expect(publicReviews.getByText(otherReview.text, { exact: true })).toHaveCount(0);
  const reveal = publicReviews.getByRole('button', { name: 'Показать рецензию со спойлером', exact: true });
  await expect(reveal).toHaveCount(1);

  await reveal.click();

  await expect(publicReviews.getByText(otherReview.text, { exact: true })).toBeVisible();
});

test('BR-REV-001, FR.CNT.09–10 — своя рецензия доступна до загрузки второй публичной страницы', async ({ page }) => {
  const ownReview = {
    id: 1, movie_id: 1, author_username: viewer.username, text: 'Моя ранняя рецензия',
    contains_spoilers: true, created_at: '2020-04-08T12:00:00Z',
  };
  const newerReviews = Array.from({ length: 10 }, (_, index) => ({
    ...ownReview, id: index + 2, author_username: `author_${index}`, text: `Новая рецензия ${index}`,
    contains_spoilers: false, created_at: '2020-04-09T12:00:00Z',
  }));
  const reviewsOfOtherMovies = Array.from({ length: 10 }, (_, index) => ({
    ...ownReview, id: index + 12, movie_id: index + 2, text: `Рецензия на другой фильм ${index}`,
    created_at: '2020-04-09T12:00:00Z',
  }));
  const profilePages: number[] = [];
  const publicPages: number[] = [];
  let publishedReview: typeof ownReview | null = ownReview;
  const updatedText = 'Моя отредактированная рецензия';

  await seedSession(page, 'viewer-token');
  await stubApi(page, {
    ...viewerMovieResponses,
    'GET /movies/1/reviews': (route, url) => {
      const currentPage = incoming(url);
      publicPages.push(currentPage);
      const reviews = publishedReview ? [...newerReviews, publishedReview] : newerReviews;
      return route.fulfill({ json: resultPage(reviews.slice((currentPage - 1) * 10, currentPage * 10), currentPage, reviews.length) });
    },
    'GET /users/reviewer/reviews': (route, url) => {
      const currentPage = incoming(url);
      profilePages.push(currentPage);
      expect(route.request().headers().authorization).toBe('Bearer viewer-token');
      const reviews = currentPage === 1 ? reviewsOfOtherMovies : [ownReview];
      return route.fulfill({ json: resultPage(reviews, currentPage, 11) });
    },
    'PATCH /reviews/1': (route) => {
      expect(route.request().postDataJSON()).toEqual({ text: updatedText });
      publishedReview = { ...ownReview, text: updatedText };
      return route.fulfill({ json: { ...publishedReview, updated_at: '2020-04-10T12:00:00Z' } });
    },
    'DELETE /reviews/1': (route) => {
      publishedReview = null;
      return route.fulfill({ status: 204 });
    },
  });

  await page.goto('/movies/1');
  await expect(page.getByRole('button', { name: 'Показать ещё' })).toBeVisible();
  await expect(page.getByText(ownReview.text, { exact: true })).toBeVisible();
  const edit = page.getByRole('button', { name: 'Редактировать', exact: true });
  const remove = page.getByRole('button', { name: 'Удалить', exact: true });
  await expect(edit).toBeEnabled();
  await expect(remove).toBeEnabled();
  expect(profilePages).toEqual([1, 2]);
  expect(publicPages).toEqual([1]);

  await edit.click();
  const draft = page.getByPlaceholder('Напишите вашу рецензию...');
  await expect(draft).toHaveValue(ownReview.text);
  await expect(page.getByRole('checkbox', { name: 'Содержит спойлеры' })).toBeChecked();
  await draft.fill(updatedText);
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.getByText(updatedText, { exact: true })).toBeVisible();

  await remove.click();
  await expect(draft).toBeEnabled();
  await expect(draft).toHaveValue('');
  await expect(page.getByText(updatedText, { exact: true })).toHaveCount(0);
});

test('BR-REV-001 — после ошибки чтения своей рецензии доступен повтор запроса', async ({ page }) => {
  let profileRequests = 0;
  await seedSession(page, 'viewer-token');
  await stubApi(page, {
    ...viewerMovieResponses,
    'GET /users/reviewer/reviews': (route) => {
      profileRequests += 1;
      return profileRequests === 1
        ? route.fulfill({ status: 503, json: { detail: 'Рецензии временно недоступны' } })
        : route.fulfill({ json: resultPage([]) });
    },
  });

  await page.goto('/movies/1');
  await expect(page.getByText('Сервис временно недоступен. Попробуйте позже.')).toBeVisible();
  const draft = page.getByPlaceholder('Напишите вашу рецензию...');
  await expect(draft).toHaveCount(0);

  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect(draft).toBeEnabled();
  expect(profileRequests).toBe(2);
});

test('FR.CRT.05 — админ выбирает фильм и сбрасывает фильтр рецензий', async ({ page }) => {
  const reviews = [1, 2].map((id) => ({
    id, movie_id: id, title: `Рецензия ${id}`, excerpt: 'Выдержка', language: 'ru',
    source: { id: 1, name: 'Источник' }, critic: null,
  }));
  const queries: { page: number; movieId: string | null }[] = [];
  await seedSession(page, 'admin-token');
  await stubApi(page, {
    'GET /auth/me': respond({ ...viewer, role: 'admin' }),
    'GET /movies': async (route, url) => {
      expect(url.searchParams.get('q')).toBe('Фильм 1');
      await route.fulfill({ json: resultPage([movie(1)]) });
    },
    'GET /admin/critic-reviews': async (route, url) => {
      const movieId = url.searchParams.get('movie_id');
      queries.push({ movieId, page: incoming(url) });
      const results = movieId === null ? reviews : reviews.filter((review) => String(review.movie_id) === movieId);
      await route.fulfill({ json: resultPage(results) });
    },
  });

  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Рецензия 2' })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Фильтр по фильму: поиск по названию' }).fill('Фильм 1');
  await page.getByRole('list', { name: 'Результаты: Фильтр по фильму' }).getByRole('button', { name: /Фильм 1/ }).click();
  await page.getByRole('button', { name: 'Применить' }).click();
  await expect(page.getByRole('heading', { name: 'Рецензия 1' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Рецензия 2' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Все фильмы' }).click();

  await expect(page.getByRole('heading', { name: 'Рецензия 2' })).toBeVisible();
  expect(queries).toEqual([
    { movieId: null, page: 1 },
    { movieId: '1', page: 1 },
    { movieId: null, page: 1 },
  ]);
});

test('FR.CNT.12 — поиск в списке сбрасывает страницу и сохраняет жанр', async ({ page }) => {
  const queries: string[] = [];
  await seedSession(page, 'viewer-token');
  await stubApi(page, {
    'GET /users/reviewer/movies': async (route, url) => {
      queries.push(url.search);
      await route.fulfill({ json: resultPage([movie(1)], incoming(url), 21, 20) });
    },
  });

  await page.goto('/lists/watched?genre_id=8&page=2');
  await expect(page.getByText('Фильм 1', { exact: true })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Поиск по названию' }).fill('Фильм');
  await page.getByRole('button', { name: 'Найти' }).click();

  await expect.poll(() => new URLSearchParams(queries.at(-1)).get('q')).toBe('Фильм');
  const search = new URLSearchParams(queries.at(-1));
  expect(search.get('genre_id')).toBe('8');
  expect(search.get('list_type')).toBe('watched');
  expect(search.get('page')).toBe('1');
});

test('FR.CNT.12 — поиск в списке принимает 200 символов Unicode без обрезания', async ({ page }) => {
  const searchTerm = '🎬'.repeat(200);
  const longerTerm = `${searchTerm}🎬`;
  const queries: (string | null)[] = [];
  await seedSession(page, 'viewer-token');
  await stubApi(page, {
    'GET /users/reviewer/movies': async (route, url) => {
      queries.push(url.searchParams.get('q'));
      await route.fulfill({ json: resultPage([movie(1)]) });
    },
  });
  await page.goto('/lists/watchlist');
  await expect(page.getByText('Фильм 1', { exact: true })).toBeVisible();

  const search = page.getByRole('searchbox', { name: 'Поиск по названию' });
  const submit = page.getByRole('button', { name: 'Найти' });
  await search.focus();
  await page.keyboard.insertText(` ${searchTerm} `);
  await submit.click();
  await expect.poll(() => queries.at(-1)).toBe(searchTerm);

  const previousUrl = page.url();
  const requestCount = queries.length;
  await search.fill(longerTerm);
  await expect(page.getByRole('alert')).toHaveText('Введите до 200 символов для поиска.');
  await expect(submit).toBeDisabled();
  await expect(search).toHaveValue(longerTerm);
  await expect(page).toHaveURL(previousUrl);

  await page.goto(`/lists/watchlist?${new URLSearchParams({ q: longerTerm })}`);
  await expect(page.getByRole('alert')).toHaveText('Введите до 200 символов для поиска.');
  await expect(page.getByText('Фильм 1', { exact: true })).toHaveCount(0);
  expect(queries).toHaveLength(requestCount);
});

test('FR.AUTH.04 — параллельные 401 используют один refresh и повторяют запросы', async ({ page }) => {
  const oldToken = mockAccessToken(viewer.id, 'viewer-session', 1000);
  const newToken = mockAccessToken(viewer.id, 'viewer-session', 2000);
  const headers: Record<string, string[]> = { ratings: [], reviews: [] };
  const refreshHeaders: (string | undefined)[] = [];
  const protectedHandler = (section: string): Handler => async (route) => {
    const authorization = route.request().headers().authorization;
    headers[section].push(authorization);
    await route.fulfill({
      status: authorization === `Bearer ${newToken}` ? 200 : 401,
      json: { section },
    });
  };
  await stubApi(page, {
    'GET /users/reviewer/ratings': protectedHandler('ratings'),
    'GET /users/reviewer/reviews': protectedHandler('reviews'),
    'POST /auth/refresh': async (route) => {
      refreshHeaders.push(route.request().headers()['x-requested-with']);
      await route.fulfill({ json: { access_token: newToken, token_type: 'bearer' } });
    },
  });
  await page.goto('/favicon.svg');

  const results = await page.evaluate(async (token) => {
    const modulePath = '/src/api/httpClient.ts';
    const { httpClient, saveAccessToken } = await import(modulePath);
    saveAccessToken(token);
    const responses = await Promise.all(['ratings', 'reviews'].map(
      (section) => httpClient.get(`/users/reviewer/${section}`),
    ));
    return responses.map((response) => response.data.section);
  }, oldToken);

  expect(results).toEqual(['ratings', 'reviews']);
  expect(refreshHeaders).toEqual(['XMLHttpRequest']);
  expect(headers).toEqual({
    ratings: [`Bearer ${oldToken}`, `Bearer ${newToken}`],
    reviews: [`Bearer ${oldToken}`, `Bearer ${newToken}`],
  });
});

test('FR.AUTH.04 — после временного сбоя refresh сессию можно восстановить повтором', async ({ page }) => {
  const oldToken = mockAccessToken(viewer.id, 'viewer-session', 1000);
  const newToken = mockAccessToken(viewer.id, 'viewer-session', 2000);
  let refreshes = 0;
  await stubApi(page, {
    'GET /users/reviewer/ratings': async (route) => {
      const valid = route.request().headers().authorization === `Bearer ${newToken}`;
      await route.fulfill({ status: valid ? 200 : 401, json: {} });
    },
    'POST /auth/refresh': async (route) => {
      refreshes += 1;
      if (refreshes === 1) {
        await route.fulfill({ status: 503, json: { detail: 'Unavailable' } });
      } else {
        await route.fulfill({ json: { access_token: newToken, token_type: 'bearer' } });
      }
    },
  });
  await page.goto('/favicon.svg');

  const result = await page.evaluate(async (token) => {
    const modulePath = '/src/api/httpClient.ts';
    const { httpClient, getAccessToken, saveAccessToken } = await import(modulePath);
    saveAccessToken(token);
    const endpoint = '/users/reviewer/ratings';
    const firstStatus = await httpClient.get(endpoint).then(
      (response) => response.status,
      (error) => error.response?.status,
    );
    const retainedToken = getAccessToken();
    const retry = await httpClient.get(endpoint);
    return { firstStatus, retainedToken, retryStatus: retry.status, finalToken: getAccessToken() };
  }, oldToken);

  expect(result).toEqual({
    firstStatus: 503,
    retainedToken: oldToken,
    retryStatus: 200,
    finalToken: newToken,
  });
  expect(refreshes).toBe(2);
});

for (const replacement of [
  { title: 'другого аккаунта', userId: 'other-user', sessionId: 'other-session' },
  { title: 'новой сессии того же аккаунта', userId: viewer.id, sessionId: 'new-session' },
]) {
  test(`FR.AUTH.04 — refresh с токеном ${replacement.title} отменяет повтор`, async ({ page }) => {
    const oldToken = mockAccessToken(viewer.id, 'viewer-session', 1000);
    const replacementToken = mockAccessToken(replacement.userId, replacement.sessionId, 2000);
    const headers: string[] = [];
    let refreshes = 0;
    await stubApi(page, {
      'GET /users/reviewer/ratings': async (route) => {
        const authorization = route.request().headers().authorization;
        headers.push(authorization);
        await route.fulfill({ status: authorization === `Bearer ${oldToken}` ? 401 : 200, json: {} });
      },
      'POST /auth/refresh': async (route) => {
        refreshes += 1;
        await route.fulfill({ json: { access_token: replacementToken, token_type: 'bearer' } });
      },
    });
    await page.goto('/favicon.svg');

    const result = await page.evaluate(async (token) => {
      const modulePath = '/src/api/httpClient.ts';
      const { getAccessToken, httpClient, saveAccessToken, SESSION_EXPIRED_EVENT } = await import(modulePath);
      let sessionCleared = false;
      window.addEventListener(SESSION_EXPIRED_EVENT, () => { sessionCleared = true; }, { once: true });
      saveAccessToken(token);
      const failure = await httpClient.get('/users/reviewer/ratings').then(
        () => null,
        (error) => error.code,
      );
      return { failure, accessToken: getAccessToken(), sessionCleared };
    }, oldToken);

    expect(result).toEqual({ failure: 'ERR_CANCELED', accessToken: null, sessionCleared: true });
    expect(headers).toEqual([`Bearer ${oldToken}`]);
    expect(refreshes).toBe(1);
  });
}

test('FR.AUTH.04 — вкладка без access восстанавливает авторизацию по refresh cookie', async ({ page, baseURL }) => {
  const newToken = mockAccessToken(viewer.id, 'viewer-session', 2000);
  const refreshCookie = 'movie_service_refresh_token=mock-refresh';
  const refreshCookies: string[] = [];
  const authHeaders: string[] = [];
  await page.context().addCookies([{
    name: 'movie_service_refresh_token', value: 'mock-refresh',
    url: new URL('/', baseURL).href, httpOnly: true, sameSite: 'Strict',
  }]);
  await stubApi(page, {
    'POST /auth/refresh': async (route) => {
      refreshCookies.push((await route.request().allHeaders()).cookie);
      await route.fulfill({ json: { access_token: newToken, token_type: 'bearer' } });
    },
    'GET /auth/me': async (route) => {
      authHeaders.push(route.request().headers().authorization);
      await route.fulfill({ json: viewer });
    },
  });
  await page.goto('/');

  await expect(page.getByRole('link', { name: 'Reviewer' })).toHaveAttribute('href', '/profile/reviewer');
  expect(refreshCookies).toEqual([refreshCookie]);
  expect([...new Set(authHeaders)]).toEqual([`Bearer ${newToken}`]);
});

test('FR.FRD.07 — поиск сохраняет полный ник после вставки @ и 20 символов', async ({ page }) => {
  const username = 'abcdefghijklmnopqrst';
  const queries: string[] = [];
  await seedSession(page, 'viewer-token');
  await stubApi(page, {
    'GET /friends': respond(resultPage([])),
    'GET /friends/requests': respond(resultPage([])),
    'GET /users': async (route, url) => {
      queries.push(url.searchParams.get('q') ?? '');
      await route.fulfill({ json: resultPage([{ username, avatar_url: null }]) });
    },
  });
  await page.goto('/friends');
  await page.getByRole('button', { name: 'Найти друзей' }).click();
  const search = page.getByRole('searchbox', { name: 'Поиск по нику' });
  await search.focus();
  await page.keyboard.insertText(`@${username}`);
  await page.getByRole('button', { name: 'Найти', exact: true }).click();

  await expect(page.getByRole('link', { name: 'Открыть профиль' })).toHaveAttribute('href', `/profile/${username}`);
  expect(queries).toEqual([username]);

  await search.fill(`@${username}u`);
  await page.getByRole('button', { name: 'Найти', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('Введите не более 20 символов ника.');
  await expect(search).toHaveValue(`@${username}u`);
  expect(queries).toEqual([username]);
});

for (const failingList of ['requests', 'friends'] as const) {
  const requirement = failingList === 'requests' ? 'FR.FRD.06' : 'FR.FRD.02';
  const title = failingList === 'requests'
    ? 'друзья доступны при сбое загрузки заявок'
    : 'заявки доступны при сбое загрузки друзей';

  test(`${requirement} — ${title}`, async ({ page }) => {
    const friend = { id: 'friend-id', username: 'friend_user', avatar_url: null };
    const sender = { id: 'sender-id', username: 'sender_user', avatar_url: null };
    const unavailable = { detail: 'Список временно недоступен' };
    const errorMessage = page.getByText('Сервис временно недоступен. Попробуйте позже.');
    let fail = true;
    await seedSession(page, 'viewer-token');
    await stubApi(page, {
      'GET /friends': (route, url) => fail && failingList === 'friends'
        ? respond(unavailable, 503)(route, url)
        : respond(resultPage([friend]))(route, url),
      'GET /friends/requests': (route, url) => fail && failingList === 'requests'
        ? respond(unavailable, 503)(route, url)
        : respond(resultPage([{ id: 1, sender, created_at: '2026-12-01T10:00:00Z' }]))(route, url),
    });
    await page.goto('/friends');
    const friendsTab = page.getByRole('button', { name: /^Мои друзья/ });
    const requestsTab = page.getByRole('button', { name: /^Входящие заявки/ });
    if (failingList === 'friends') await requestsTab.click();

    const availableUser = failingList === 'requests' ? friend : sender;
    await expect(page.getByRole('link', { name: `@${availableUser.username}` })).toBeVisible();
    await expect(errorMessage).toHaveCount(0);

    await (failingList === 'requests' ? requestsTab : friendsTab).click();
    await expect(errorMessage).toBeVisible();
    fail = false;
    await page.getByRole('button', { name: 'Повторить' }).click();

    const recoveredUser = failingList === 'requests' ? sender : friend;
    await expect(page.getByRole('link', { name: `@${recoveredUser.username}` })).toBeVisible();
  });
}
