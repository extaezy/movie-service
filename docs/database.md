# База данных и ER-схема

## Размещение

Миграция `20261202_0006` добавляет к `movie_service.users` только `refresh_token_hash` (nullable VARCHAR(64), уникальный индекс) и `refresh_token_expires_at` (nullable TIMESTAMPTZ). Оба поля одновременно NULL либо заполнены, что проверяет CHECK. Новые таблицы не создаются. При входе сохраняются SHA-256-хеш случайного refresh-токена и срок через 7 дней; новый вход заменяет предыдущий refresh, выход очищает поля только для предъявленного токена. Открытая строка хранится лишь в HttpOnly cookie браузера и не сохраняется в БД. Проверка refresh не продлевает срок и не заменяет токен; несколько вкладок могут безопасно обновлять access параллельно.

Миграция `20261202_0005` добавляет только столбец `movie_service.movies.nyt_scanned`: BOOLEAN, NOT NULL, по умолчанию false. Флаг становится true после успешного архивного поиска, в том числе с пустым результатом. Проверенные фильмы больше не участвуют в архивном сканировании. Новые фильмы автоматически получают false; фильмы без даты выхода ожидают появления даты и не помечаются проверенными. Отдельной таблицы очереди, счётчика ошибок и дат повторных проверок нет. При переходе с локального варианта миграции с очередью его сначала откатывают, затем применяют вариант с флагом; завершённые проверки переносятся из локального снимка прогресса. Запись `nyt_catalog_reviews` в существующей `external_sync_states` сохраняет аренду обработчика; даты ежедневной синхронизации остаются в `nyt_daily_reviews`.

Ежедневный импорт NYT использует служебную таблицу `movie_service.external_sync_states`: `name` (PK), `initial_sync_date` (начало первого окна синхронизации, nullable до первого запуска), `last_synced_date` (последний полностью обработанный день UTC, nullable), `lease_token` (UUID текущей задачи, nullable), `lease_expires_at` (время истечения аренды, nullable). Начальная дата сохраняется до первого HTTP-запроса, чтобы сбой первой синхронизации не сдвигал окно вперёд при повторном запуске. Миграция `20261127_0004` создаёт таблицу с RLS без клиентских политик. Прогресс обновляется после полной обработки дня; страницы сохраняются отдельно, повторное чтение безопасно благодаря уникальности рецензий. Аренда предотвращает параллельные ежедневные импорты между процессами и освобождается при завершении; после аварии истекает через 30 минут.

Открытие фильма из поиска автоматически наполняет существующие `movies`, `genres`, `movie_genres`. Данные берутся только из подробного ответа TMDB, не из тела пользовательского запроса. Одна транзакция сохраняет фильм и жанры; UNIQUE по `tmdb_id` и составной PK связи защищают от дублей. Существующие записи при открытии не перезаписываются. Схема и миграции для этого сценария не меняются.

PostgreSQL размещается в общем проекте Supabase. Участники подключают локальный backend к одной базе через `backend/.env`. Предметные таблицы и история Alembic находятся в схеме `movie_service`. Служебные схемы Supabase `auth`, `storage`, `public` не управляются миграциями приложения.

Используется собственная авторизация FastAPI и JWT. Таблица `movie_service.users` не связана с `auth.users` Supabase. Подготовленная миграция создаёт 12 предметных таблиц. FR.AUTH.05 реализован через `users.auth_session_id`; отдельная таблица сессий не используется.

Миграция `20261203_0007` добавляет nullable UUID `users.auth_session_id`. Все три поля (ID сессии, хеш refresh, срок refresh) одновременно NULL либо заполнены, что проверяет CHECK `auth_session_fields`. При входе создаётся новый UUID; refresh сохраняет его, logout очищает все три поля только при совпадении хеша предъявленного refresh. Access JWT содержит sid, равный этому UUID. Миграция очищает прежние refresh, поэтому после обновления нужен повторный вход. Downgrade также очищает сессии.

Схему `movie_service` не следует добавлять в Exposed schemas Data API. На всех предметных таблицах включён RLS без клиентских политик. Backend подключается напрямую как владелец таблиц, а прикладные права проверяет FastAPI. Для отдельной ограниченной роли потребуются явные права и RLS-политики.

Настройка: [supabase-setup.md](supabase-setup.md).

## ER-диаграммы

### Пользователи и дружба

```mermaid
erDiagram
    USERS ||--o| PROFILES : user_id
    USERS ||--o{ FRIENDSHIPS : user_low_id
    USERS ||--o{ FRIENDSHIPS : user_high_id
    USERS ||--o{ FRIENDSHIPS : requested_by_id
```

PK/FK профиля гарантирует не более одного профиля. Регистрация создаёт пользователя и профиль одной транзакцией, поэтому через штатную регистрацию профиль обязателен.

### Каталог

```mermaid
erDiagram
    MOVIES ||--o{ MOVIE_GENRES : movie_id
    GENRES ||--o{ MOVIE_GENRES : genre_id
```

### Оценки и рецензии

```mermaid
erDiagram
    USERS ||--o{ RATINGS : user_id
    MOVIES ||--o{ RATINGS : movie_id
    USERS ||--o{ USER_REVIEWS : user_id
    MOVIES ||--o{ USER_REVIEWS : movie_id
```

### Списки

```mermaid
erDiagram
    USERS ||--o{ USER_MOVIE_ENTRIES : user_id
    MOVIES ||--o{ USER_MOVIE_ENTRIES : movie_id
```

### Рецензии критиков

```mermaid
erDiagram
    MOVIES ||--o{ CRITIC_REVIEWS : movie_id
    CRITIC_SOURCES ||--o{ CRITICS : source_id
    CRITIC_SOURCES ||--o{ CRITIC_REVIEWS : source_id
    CRITICS |o--o{ CRITIC_REVIEWS : critic_id
```

Автор необязателен. Если он указан, составной FK `(critic_id, source_id)` требует совпадения источника автора и рецензии. Запись критика обозначает автора в конкретном издании; совпадение имён само по себе не идентифицирует человека.

## Общие правила

- ID пользователей и все ссылки на пользователей — UUID. Остальные самостоятельные ID — INTEGER Identity.
- События — TIMESTAMP WITH TIME ZONE; приложение передаёт UTC. Дата выхода фильма — DATE.
- `created_at` и начальный `updated_at` задаются серверным `now()`. SQLAlchemy обновляет `updated_at` через ORM; прямой SQL должен обновлять его явно. Триггер не создаётся.
- Username: 4–20 символов, шаблон действующего API, сравнение с учётом регистра. Email одинаково нормализуется через EmailStr при регистрации и входе, без дополнительного приведения всего адреса к нижнему регистру. UNIQUE применяется к сохранённым значениям.
- Python-атрибут `User.hashed_password` соответствует столбцу `users.password_hash`; хранятся Argon2id-хеши. Поля password_confirm в базе нет.
- Среднее пользовательских оценок вычисляется из ratings; при отсутствии оценок среднее отсутствует. Локальный каталог сортируется по сохранённому `movies.tmdb_vote_average`, без использования пользовательских оценок. Отсутствующие рейтинги идут в конце при обоих направлениях, равные значения упорядочиваются по `movies.id`.

## Поля

PK — первичный ключ, FK — ссылка. Обязательность указана явно. Значение по умолчанию применяется, если поле не передано.

### `critic_sources`

| Поле | PostgreSQL | Обязательно | Ключ / значение по умолчанию |
|---|---|---|---|
| `id` | `INTEGER` | да | PK; Identity |
| `name` | `TEXT` | да | — |
| `website_url` | `TEXT` | нет | — |
| `language` | `VARCHAR(10)` | нет | — |
| `source_type` | `VARCHAR(20)` | да | по умолчанию `manual` |
| `is_active` | `BOOLEAN` | да | по умолчанию `true` |

- CHECK: `char_length(btrim(name)) > 0`.
- CHECK: `source_type IN ('api', 'manual')`.

### `genres`

| Поле | PostgreSQL | Обязательно | Ключ / значение по умолчанию |
|---|---|---|---|
| `id` | `INTEGER` | да | PK; Identity |
| `tmdb_id` | `INTEGER` | да | — |
| `name` | `VARCHAR(100)` | да | — |

- CHECK: `char_length(btrim(name)) > 0`.
- CHECK: `tmdb_id > 0`.
- UNIQUE: `tmdb_id`.

### `movies`

| Поле | PostgreSQL | Обязательно | Ключ / значение по умолчанию |
|---|---|---|---|
| `id` | `INTEGER` | да | PK; Identity |
| `tmdb_id` | `INTEGER` | да | — |
| `title` | `TEXT` | да | — |
| `original_title` | `TEXT` | нет | — |
| `overview` | `TEXT` | нет | — |
| `release_date` | `DATE` | нет | — |
| `poster_path` | `TEXT` | нет | — |
| `runtime` | `INTEGER` | нет | — |
| `original_language` | `VARCHAR(10)` | нет | — |
| `tmdb_vote_average` | `NUMERIC(5,3)` | нет | Средняя оценка TMDB |
| `tmdb_vote_count` | `INTEGER` | нет | Число голосов TMDB |
| `tmdb_rating_updated_at` | `TIMESTAMP WITH TIME ZONE` | нет | Время записи рейтинга TMDB |
| `updated_at` | `TIMESTAMP WITH TIME ZONE` | да | по умолчанию `now()` |

- CHECK: `char_length(btrim(title)) > 0`.
- CHECK: `runtime IS NULL OR runtime > 0`.
- CHECK: `tmdb_id > 0`.
- CHECK: `tmdb_vote_average BETWEEN 0 AND 10`, `tmdb_vote_count >= 0`. При отсутствии голосов средняя оценка равна `NULL`.
- UNIQUE: `tmdb_id`.
- Дополнительные индексы: `release_date`.

### `users`

| Поле | PostgreSQL | Обязательно | Ключ / значение по умолчанию |
|---|---|---|---|
| `id` | `UUID` | да | PK; по умолчанию `gen_random_uuid()` |
| `username` | `VARCHAR(20)` | да | — |
| `email` | `VARCHAR(254)` | да | — |
| `password_hash` | `TEXT` | да | — |
| `role` | `VARCHAR(20)` | да | по умолчанию `user` |
| `is_active` | `BOOLEAN` | да | по умолчанию `true` |
| `auth_session_id` | `UUID` | нет | ID текущей сессии, совпадает с sid в access |
| `refresh_token_hash` | `VARCHAR(64)` | нет | уникальный индекс; SHA-256-хеш refresh |
| `refresh_token_expires_at` | `TIMESTAMP WITH TIME ZONE` | нет | срок refresh |
| `created_at` | `TIMESTAMP WITH TIME ZONE` | да | по умолчанию `now()` |

- CHECK: `role IN ('user', 'admin')`.
- CHECK: `username ~ '^[a-zA-Z0-9]+(_[a-zA-Z0-9]+)*$'`.
- CHECK: `char_length(username) BETWEEN 4 AND 20`.
- CHECK: ID сессии, хеш и срок refresh одновременно NULL либо заполнены.
- UNIQUE: `email`.
- UNIQUE: `username`.

### `critics`

| Поле | PostgreSQL | Обязательно | Ключ / значение по умолчанию |
|---|---|---|---|
| `id` | `INTEGER` | да | PK; Identity |
| `name` | `TEXT` | да | — |
| `source_id` | `INTEGER` | да | FK → `movie_service.critic_sources.id` |
| `profile_url` | `TEXT` | нет | — |

- CHECK: `char_length(btrim(name)) > 0`.
- UNIQUE: `id, source_id`.
- Дополнительные индексы: `source_id`.

### `friendships`

| Поле | PostgreSQL | Обязательно | Ключ / значение по умолчанию |
|---|---|---|---|
| `id` | `INTEGER` | да | PK; Identity |
| `user_low_id` | `UUID` | да | FK → `movie_service.users.id` |
| `user_high_id` | `UUID` | да | FK → `movie_service.users.id` |
| `requested_by_id` | `UUID` | да | FK → `movie_service.users.id` |
| `status` | `VARCHAR(20)` | да | по умолчанию `pending` |
| `created_at` | `TIMESTAMP WITH TIME ZONE` | да | по умолчанию `now()` |
| `updated_at` | `TIMESTAMP WITH TIME ZONE` | да | по умолчанию `now()` |

- CHECK: `user_low_id < user_high_id`.
- CHECK: `requested_by_id IN (user_low_id, user_high_id)`.
- CHECK: `status IN ('pending', 'accepted', 'rejected')`.
- UNIQUE: `user_low_id, user_high_id`.
- Дополнительные индексы: `user_high_id, status`; `user_low_id, status`; `requested_by_id`.

### `movie_genres`

| Поле | PostgreSQL | Обязательно | Ключ / значение по умолчанию |
|---|---|---|---|
| `movie_id` | `INTEGER` | да | PK; FK → `movie_service.movies.id` |
| `genre_id` | `INTEGER` | да | PK; FK → `movie_service.genres.id` |

- Составной PK: `movie_id, genre_id`.
- Дополнительные индексы: `genre_id`.

### `profiles`

| Поле | PostgreSQL | Обязательно | Ключ / значение по умолчанию |
|---|---|---|---|
| `user_id` | `UUID` | да | PK; FK → `movie_service.users.id` |
| `display_name` | `VARCHAR(100)` | нет | — |
| `bio` | `TEXT` | нет | — |
| `avatar_url` | `TEXT` | нет | — |
| `is_private` | `BOOLEAN` | да | по умолчанию `false` |

Для загруженных фотографий `avatar_url` содержит путь `/users/avatars/{uuid}`, для прежних аватаров может содержать абсолютный HTTP/HTTPS URL. Файлы хранятся отдельно в `backend/uploads/avatars` и включаются в резервное копирование отдельно от PostgreSQL.

- CHECK: `bio IS NULL OR char_length(bio) <= 1000`.

### `ratings`

| Поле | PostgreSQL | Обязательно | Ключ / значение по умолчанию |
|---|---|---|---|
| `user_id` | `UUID` | да | PK; FK → `movie_service.users.id` |
| `movie_id` | `INTEGER` | да | PK; FK → `movie_service.movies.id` |
| `score` | `SMALLINT` | да | — |
| `created_at` | `TIMESTAMP WITH TIME ZONE` | да | по умолчанию `now()` |
| `updated_at` | `TIMESTAMP WITH TIME ZONE` | да | по умолчанию `now()` |

- CHECK: `score BETWEEN 1 AND 10`.
- Составной PK: `user_id, movie_id`.
- Дополнительные индексы: `movie_id`.

### `user_movie_entries`

| Поле | PostgreSQL | Обязательно | Ключ / значение по умолчанию |
|---|---|---|---|
| `user_id` | `UUID` | да | PK; FK → `movie_service.users.id` |
| `movie_id` | `INTEGER` | да | PK; FK → `movie_service.movies.id` |
| `list_type` | `VARCHAR(20)` | да | PK |
| `created_at` | `TIMESTAMP WITH TIME ZONE` | да | по умолчанию `now()` |

- CHECK: `list_type IN ('watchlist', 'watched', 'favorite')`.
- Составной PK: `user_id, movie_id, list_type`.
- Дополнительные индексы: `movie_id`; `user_id, list_type`.

### `user_reviews`

| Поле | PostgreSQL | Обязательно | Ключ / значение по умолчанию |
|---|---|---|---|
| `id` | `INTEGER` | да | PK; Identity |
| `user_id` | `UUID` | да | FK → `movie_service.users.id` |
| `movie_id` | `INTEGER` | да | FK → `movie_service.movies.id` |
| `text` | `TEXT` | да | — |
| `contains_spoilers` | `BOOLEAN` | да | по умолчанию `false` |
| `created_at` | `TIMESTAMP WITH TIME ZONE` | да | по умолчанию `now()` |
| `updated_at` | `TIMESTAMP WITH TIME ZONE` | да | по умолчанию `now()` |

- CHECK: `char_length(btrim(text)) > 0`.
- UNIQUE: `user_id, movie_id`.
- Дополнительные индексы: `movie_id, created_at`.

### `critic_reviews`

| Поле | PostgreSQL | Обязательно | Ключ / значение по умолчанию |
|---|---|---|---|
| `id` | `INTEGER` | да | PK; Identity |
| `movie_id` | `INTEGER` | да | FK → `movie_service.movies.id` |
| `critic_id` | `INTEGER` | нет | FK → `movie_service.critics.id` |
| `source_id` | `INTEGER` | да | FK → `movie_service.critic_sources.id`; FK → `movie_service.critics.source_id` |
| `external_id` | `TEXT` | нет | — |
| `title` | `TEXT` | нет | — |
| `excerpt` | `TEXT` | да | — |
| `external_url` | `TEXT` | да | — |
| `language` | `VARCHAR(10)` | да | — |
| `original_score` | `NUMERIC(12, 4)` | нет | Старое поле, новые рецензии не заполняют |
| `score_scale` | `NUMERIC(12, 4)` | нет | Старое поле, новые рецензии не заполняют |
| `normalized_score` | `NUMERIC(6, 4)` | нет | Старое поле, новые рецензии не заполняют |
| `verdict` | `TEXT` | нет | Старое поле, новые рецензии не заполняют |
| `published_at` | `TIMESTAMP WITH TIME ZONE` | нет | — |
| `moderation_status` | `VARCHAR(20)` | да | по умолчанию `published` |

- CHECK: `moderation_status IN ('pending', 'published', 'rejected')`.
- CHECK: `char_length(btrim(excerpt)) > 0`.
- CHECK: `char_length(btrim(external_url)) > 0`.
- CHECK: `char_length(btrim(verdict)) > 0`; NULL разрешён. Ограничение сохранено для совместимости старых данных.
- CHECK: `(original_score IS NULL AND score_scale IS NULL AND normalized_score IS NULL) OR (original_score IS NOT NULL AND score_scale IS NOT NULL AND normalized_score IS NOT NULL AND score_scale > 0 AND original_score >= 0 AND original_score <= score_scale AND normalized_score BETWEEN 0 AND 10)`.
- UNIQUE: `external_url`.
- UNIQUE: `source_id, external_id`.
- Дополнительные индексы: `critic_id, source_id`; `movie_id, language`.

## Бизнес-правила

- Одна актуальная оценка и не более одной рецензии пользователя на фильм. Оценка и текст независимы.
- Фильм может одновременно быть в watchlist, watched, favorite. Сочетание пользователя, фильма и списка уникально.
- Для дружбы `user_low_id < user_high_id`; пара уникальна; отправитель является её участником. Статусы: pending, accepted, rejected. Переходы и права получателя проверяет backend.
- URL профессиональной рецензии уникален глобально; external_id уникален внутри источника и может быть NULL.
- Рецензии NYT используют существующие предметные таблицы: источник `api` с адресом `https://www.nytimes.com/`, язык `en`; `external_id` хранит `_id` статьи NYT. Автор берётся из byline. Новые записи сразу опубликованы, старые записи при повторном импорте не обновляются. Ссылки нормализуются без query и fragment; конфликт URL или source/external_id пропускает статью. Архивный импорт не требует отдельной таблицы, ежедневное обновление использует служебную `external_sync_states` из миграции `20261127_0004`.
- При ручном добавлении backend находит или создаёт источник типа `manual` по имени и базовому URL публикации, автора — по имени и источнику. Имя сравнивается с учётом регистра после обрезки пробелов. Транзакционная advisory-блокировка на идентичность ручного источника сериализует создание источника и его авторов без добавления ограничений к существующей схеме. Справочники и рецензия фиксируются одной транзакцией; повторный URL откатывает изменения запроса. Удаление рецензии не удаляет справочники.
- Новые рецензии критиков не содержат структурированных оценок и вердикта. Старые поля сохраняются в БД без потери данных, но не используются API и интерфейсом. Прежнее CHECK-ограничение числовых полей остаётся для совместимости исторических записей; новые записи сохраняют все эти поля как NULL.
- moderation_status сохранён из исходной схемы: pending, published, rejected; по умолчанию published. Отдельный процесс модерации и новые endpoint'ы эта миграция не реализует.
- Описание профиля ограничено 1000 символами, отображаемое имя — 100; поля необязательны.

## Удаление

| Родитель | Поведение |
|---|---|
| Пользователь | CASCADE на профиль, дружбу, списки, оценки, пользовательские рецензии |
| Фильм | CASCADE на связи жанров, списки, оценки, пользовательские и профессиональные рецензии |
| Жанр | CASCADE на movie_genres; фильмы сохраняются |
| Источник | RESTRICT при наличии критиков или рецензий; для отключения используется is_active |
| Критик | RESTRICT при наличии рецензий |

Правила целостности не добавляют отсутствующие в API пользовательские операции удаления аккаунта или каталога.

## Миграции

Начальная ревизия: `20261101_0001`. История: `movie_service.alembic_version`. Env Alembic создаёт служебную схему при необходимости; миграция создаёт предметные таблицы. Откат удаляет предметные таблицы, оставляя схему и инфраструктуру Alembic.

Ревизия `20261113_0002` добавляет три поля рейтинга TMDB в `movie_service.movies`. Для существующих карточек поля остаются `NULL`. Откат этой ревизии удаляет эти поля и сохранённые в них значения.

Ревизия `20261126_0003` разрешает NULL в старом поле `critic_reviews.verdict`; существующие оценки и вердикты не удаляются и не изменяются. Перед запуском обновлённого backend требуется `alembic upgrade head`. Откат возвращает NOT NULL и возможен только при отсутствии NULL в этом столбце; если новые рецензии уже созданы без вердикта, откат завершится ошибкой без удаления или подмены их содержимого.

Автогенерация ограничена схемой movie_service. Используются Direct connection или Session pooler, не Transaction pooler. PostgreSQL session advisory lock предотвращает одновременное выполнение миграций. Применённые миграции не редактируются; изменения оформляются новыми ревизиями и проверяются на отдельной тестовой базе.
