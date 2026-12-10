# Матрица покрытия требований

Область — действующие требования и API-контракт MVP. Основной текст требований имеет приоритет перед ошибочными соответствиями ID в RTM. Команды запуска приведены в [инструкции](README.md).

Наличие теста означает наличие проверки перечисленного условия. Полное покрытие бизнес-требования устанавливается по всем его сценариям, включая ещё не реализованные и не проверенные.

## Авторизация

| Требование / условие | Основная автоматизация | Границы |
|---|---|---|
| FR.AUTH.01; создание пользователя и профиля, Argon2id | test_registration_commits_user_and_profile | Настоящие commit и повторное подключение PostgreSQL |
| FR.AUTH.01 и API; обязательность полей, типы, email, безопасный 422 | test_registration_validation_errors_do_not_expose_input | 17 вариантов; ошибка нужного поля, отсутствие значений запроса и записей в БД |
| FR.AUTH.01 и БД; длина и формат username | test_registration_validates_username_length; test_registration_validates_username_format | Границы и разрешённые/запрещённые форматы сохранены |
| FR.AUTH.02; последовательные и конкурентные дубли | test_duplicate_registration_is_conflict; test_concurrent_registration_rejects_duplicates | Username и email проверяются отдельно |
| API; регистр username | test_registration_treats_usernames_as_case_sensitive; test_login_preserves_username_case | Разные учётные записи и точный поиск |
| API; атомарность регистрации | test_registration_rolls_back_when_profile_creation_fails | Ошибка после flush пользователя не оставляет пользователя и профиль |
| FR.AUTH.03–04; вход по username/email, выдача и применение токена | test_login_and_me | PostgreSQL, оба предусмотренных идентификатора |
| FR.AUTH.04, NFR.SEC.05; нормализация email и параметры JWT | test_login_issues_usable_token_without_sensitive_fields | Один HTTP-вход с верхним регистром домена; HS256, sub/iat/exp, 1800 секунд и /auth/me |
| FR.AUTH.03 и API; неверная структура входа | test_login_requires_fields_without_repository_calls; test_login_rejects_invalid_field_types_without_repository_calls | Отсутствие, null и объект для обоих полей |
| FR.AUTH.03, NFR.SEC.02; неверные данные и неактивность | test_inactive_user_and_wrong_credentials_are_rejected; test_unknown_user_and_wrong_password_have_same_unauthorized_response | Реальная деактивация; в API отдельно остаются неизвестный и некорректный email |
| API; пароль не нормализуется | test_login_does_not_trim_password | Пробел в начале и конце |
| NFR.SEC.02; текущая учётная запись | test_me_returns_token_owner; test_me_rejects_unknown_token_owner | Два владельца проверяются с PostgreSQL; отсутствующий UUID — на API с подменённым чтением |
| NFR.SEC.05; недействительный токен | test_me_rejects_missing_or_malformed_credentials_without_lookup; test_me_rejects_invalid_jwt_before_user_lookup | 4 варианта заголовка и 9 вариантов JWT; HTTP 401 и WWW-Authenticate |
| FR.AUTH.04–05; восстановление и завершение сессии | test_refresh_restores_session_without_access_token; test_logout_clears_cookie_and_revokes_refresh_token; test_logout_immediately_revokes_existing_access_token; test_second_login_revokes_previous_refresh_cookie | PostgreSQL, действующая и отозванная cookie, отзыв access JWT после выхода |

## Фильмы и внешняя интеграция

| Требование / условие | Основная автоматизация | Границы |
|---|---|---|
| FR.MOV.04; поиск, пустая выдача, границы q/page | test_search_is_public_and_uses_external_ids_without_database; test_search_returns_empty_results; test_search_accepts_parameter_boundaries; test_search_rejects_invalid_parameters_without_external_calls | HTTP API; поиск не использует БД; формат внешнего запроса отдельно проверяет test_search_sends_expected_request_and_normalizes_response |
| API; длина q после strip | test_search_validates_length_after_trimming | BR-MOV-001 исправлен, отметка xfail снята |
| FR.MOV.05–06; карточка, импорт, жанры, нормализация NULL | test_movie_import_commits_movie_genres_and_links; test_movie_import_persists_unknown_date_and_runtime | Ответ и сохранение проверяются вместе на PostgreSQL |
| FR.MOV.06, BRULE.MOV.01–02; повторное чтение и отсутствие дублей | test_cached_movie_is_read_from_database_without_tmdb; test_movie_import_reuses_existing_genres_and_deduplicates_links | Сохранённая карточка доступна без TMDB; жанры и связи проверяются в БД |
| FR.MOV.06; конкурентные открытия | test_concurrent_movie_imports_keep_one_card; test_concurrent_movie_imports_share_one_genre | Отдельные гонки для одной карточки и общего жанра сохранены |
| API; неверный ID, отсутствующий фильм, отказ импорта | test_invalid_movie_ids_do_not_reach_repositories; test_unknown_local_movie_is_not_found_without_import; test_failed_movie_import_leaves_catalog_empty | 404, adult, неверный внешний ID, таймаут; отсутствие записей в БД |
| API; атомарность импорта | test_movie_import_rolls_back_all_catalog_rows_after_database_failure | Откат фильма, жанра и связи после фактических вставок |
| FR.MOV.01–03; локальный каталог | test_catalog_filters_saved_movies_without_tmdb; test_catalog_sorts_dates_with_id_ties; test_catalog_descending_dates_include_today_and_exclude_future_and_unknown; test_catalog_ranks_saved_movies_by_weighted_tmdb_rating; test_catalog_rating_paginates_filtered_movies_with_stable_ties | Фильтры, граница даты выхода, взвешенный рейтинг и пагинация при равных баллах |
| API; пагинация и стабильный порядок | test_catalog_pagination_counts_at_page_boundaries; test_catalog_out_of_range_page_preserves_filtered_totals; test_catalog_keeps_stable_order_across_page_boundary | Пустая/полная/неполная страницы, выход за пределы, счётчики после фильтрации, два направления сортировки |
| FR.MOV.01–03; витрина TMDB | test_discover_is_public_and_translates_request_parameters; test_discover_rejects_invalid_parameters_without_http_or_database; test_discover_ranks_and_filters_candidates_from_both_orders; test_discover_paginates_cached_ranking_and_caps_candidate_pages; test_discover_reloads_ranking_after_upstream_page_failure | Параметры TMDB, отбор и ранжирование, дубли, пагинация из кэша и восстановление после ошибки |
| API; предел витрины и нормализация ответа | test_discover_caps_total_pages_and_preserves_results; test_discover_ignores_unknown_upstream_fields | 499/500/501; дополнительные поля страницы и фильма проверяются вместе |
| API; классы ошибок TMDB, HTTPS и защита ключа | test_upstream_http_errors_are_safe_bad_gateway_responses; test_network_failures_become_safe_bad_gateway_responses; test_invalid_json_becomes_bad_gateway; test_unsafe_base_url_is_rejected | 302/401/429/500 для общего обработчика страниц и отдельного обработчика карточки; таймаут/сеть; без повторения discover |
| API; особенности ошибок карточки и витрины | test_get_movie_preserves_not_found_status; test_get_movie_handles_adult_content; test_discover_upstream_not_found_returns_safe_502; test_failed_movie_import_does_not_save_data | 404 карточки отличается от 502 витрины |
| API; некорректные данные и отсутствие настройки TMDB | test_invalid_movie_details_become_bad_gateway; test_invalid_search_response_becomes_bad_gateway; test_discover_invalid_upstream_data_returns_safe_502; test_unconfigured_tmdb_returns_503_without_saving; test_missing_token_is_configuration_error_without_http | В адаптере проверяется формат данных; API подтверждает безопасный ответ |
| NFR.REL.01; восстановление TMDB и работа локальных функций | test_movie_import_recovers_after_timeout; test_discover_recovers_after_network_failure_without_database; test_cached_movie_is_read_from_database_without_tmdb | Повторный запрос через то же приложение; локальная карточка не требует TMDB |
| FR.MOV.07 — выбор похожих фильмов | test_similar_movies_use_two_rank_groups_and_reload_without_saving | 3 кандидата из первых 20 и 12 из следующих 130. Граница восьми страниц, перемешивание, новый запрос при повторе и отсутствие записей в БД |
| FR.MOV.07 — исключения и дополнение подборки | test_similar_movies_filter_and_fill_from_remaining_candidates | Исходный фильм, adult и дубли исключаются. Из двух доступных кандидатов возвращаются оба, из 17 кандидатов без второй группы — 15 |
| FR.MOV.07 — обработка ошибок рекомендаций | test_similar_movies_reject_incomplete_upstream_results; test_similar_movies_require_saved_source_movie | Сбой второй страницы и неверный номер страницы дают 502 без частичного результата. Отсутствующий фильм даёт 404 без запроса к TMDB |

## Оценки фильмов

Небольшой набор проверяет API оценок через настоящее приложение и отдельную PostgreSQL. Используются существующие фикстуры пользователя, фильма и клиента. Тестовый JWT создаётся для подготовленного пользователя; сценарии входа проверяются отдельно.

| Блок | Требование / условие | Основная автоматизация | Проверяемые варианты |
|---|---|---|---|
| Допустимые значения | FR.CNT.03–04, BRULE.CNT.07 | test_rating_api_accepts_score_boundaries; test_rating_api_rejects_invalid_scores | 1 и 10 сохраняются; 0, 11, дробь и boolean дают 422 без записи |
| Изменение и удаление | FR.CNT.03,05–06, BRULE.CNT.01–02, API агрегата | test_rating_api_updates_and_deletes_one_rating | 8 заменяется на 6 без второй записи; удаление даёт 204; количество и средняя оценка обновляются, после удаления равны 0 и null |
| Авторизация и владелец | NFR.SEC.02, API операций текущего пользователя | test_rating_api_requires_authentication; test_rating_api_keeps_users_ratings_independent | PUT и DELETE без токена дают 401 и сохраняют прежнюю оценку; два пользователя имеют независимые оценки, изменение и удаление оценки второго сохраняют оценку первого; среднее для 8 и 5 равно 6,5 |
| Округление среднего | FR.CNT.03 — выставление оценки, API агрегата | test_movie_rating_aggregate_rounds_to_two_decimals | PostgreSQL округляет среднее 8, 8 и 7 до 7,67. Карточка возвращает три голоса |
| Вклад закрытого профиля | NFR.SEC.03 — приватность профиля и анонимный вклад оценки | test_private_profile_rating_contributes_without_revealing_the_voter | Оценка включена в агрегат, личная история скрыта. Ответы для закрытой и отсутствующей истории совпадают |
| Исходная оценка TMDB | FR.MOV.03 — рейтинг TMDB, FR.MOV.06 — сохранение карточки | test_movie_import_persists_original_tmdb_rating_on_cached_card | Исходные оценка и число голосов сохраняются. Повторное чтение из БД возвращает те же значения без обращения к TMDB |

## Списки фильмов

| Требование / условие | Основная автоматизация | Границы |
|---|---|---|
| FR.CNT.01, BRULE.CNT.06; повторное добавление | test_adding_same_movie_to_watchlist_does_not_duplicate_it | Первый POST даёт 201, повторный даёт 200; чтение возвращает одну запись |
| FR.CNT.02; повторное удаление | test_removing_same_movie_from_watchlist_twice_keeps_it_empty | Оба DELETE дают 204 без тела; после удаления список пуст |
| BRULE.CNT.05; независимость списков | test_removing_movie_from_watchlist_preserves_other_lists | Один фильм входит в три списка; удаление из watchlist сохраняет фильм в watched и favorite |
| FR.CNT.02; удаление без токена | test_removing_movie_from_watchlist_without_token_preserves_entry | DELETE даёт 401; запись остаётся в списке владельца |
| FR.USER.06; закрытый список и гость | test_private_watchlist_is_visible_to_owner_but_hidden_from_guest | Владелец получает список; для гостя закрытый и несуществующий списки дают одинаковые ответы 404 |
| FR.USER.06; доступ подтверждённого друга | test_friend_can_read_private_watchlist_after_acceptance | Один и тот же пользователь получает 404 при pending и 200 с фильмом при accepted |
| FR.CNT.01 — добавление фильма, NFR.SEC.02 — авторизация | test_guest_cannot_add_movie_or_alter_saved_entries | Каждый из трёх списков отклоняет добавление без токена. Существующая запись остаётся в БД |
| FR.CNT.12 — поиск и фильтрация личных списков | test_personal_list_search_is_case_insensitive; test_personal_list_combines_search_and_genre_before_pagination; test_favorites_reject_search_and_genre_filters | Поиск в двух списках, пересечение условий до пагинации, запрет фильтров для «Любимого» |
| FR.MOV.08 — справочник жанров локального каталога | test_catalog_genres_only_include_linked_genres_once_in_order | Только жанры сохранённых фильмов, без дублей. Порядок по имени и внутреннему ID |

## Пользовательские рецензии

| Требование / условие | Основная автоматизация | Границы |
|---|---|---|
| FR.CNT.07, BRULE.CNT.03; одна рецензия на фильм | test_second_review_for_same_movie_preserves_first_review | Повторный POST даёт 409; публичная выдача сохраняет первую рецензию |
| FR.CNT.09, BRULE.CNT.04; частичное изменение | test_updating_review_text_preserves_spoiler_flag | PATCH меняет текст и сохраняет ID и признак спойлеров |
| FR.CNT.09 — изменение признака спойлера | test_review_author_can_toggle_spoiler_without_changing_text | В обоих направлениях меняется только флаг. ID, текст, фильм и дата создания сохраняются, новая отметка видна в публичном списке |
| FR.CNT.10; удаление и повторная публикация | test_deleting_review_allows_author_to_create_another | DELETE даёт 204; выдача пуста; автор может создать новую рецензию |
| FR.CNT.09–10; права автора | test_another_user_cannot_update_or_delete_review | PATCH и DELETE от другого пользователя дают 404; рецензия сохраняется |
| FR.CNT.11; публичное чтение | test_guest_can_read_review_from_private_profile | Гость видит на странице фильма рецензию автора с закрытым профилем |
| FR.CNT.07 — публикация рецензии, API валидации | test_user_review_creation_rejects_invalid_text | Пустая строка, пробельный текст и нулевой символ дают 422. Запись не создаётся |
| FR.CNT.07 — публикация рецензии, NFR.SEC.02 — авторизация | test_guest_cannot_publish_user_review | Без токена API возвращает 401. Запись не создаётся |
| FR.CNT.11 — публичная выдача рецензий, API пагинации | test_public_user_reviews_paging_has_stable_order_and_totals | 11 рецензий с одной датой разбиваются на 10 и 1. Порядок стабильный, третья страница пуста |

## Профили и дружба

| Требование / условие | Основная автоматизация | Границы |
|---|---|---|
| FR.USER.01–02 — просмотр и редактирование профиля, FR.USER.04 — доступ к открытому профилю | test_owner_reads_and_edits_only_own_profile | Владелец меняет имя. Пропущенное описание и чужой профиль сохраняются |
| FR.USER.03 — изменение приватности, FR.USER.05 — краткий закрытый профиль | test_private_profile_only_exposes_username_and_avatar | Закрытие оставляет гостю и постороннему только username и аватар. Владелец видит полные данные, открытие возвращает публичный доступ |
| FR.USER.06 — доступ к истории закрытого профиля, NFR.SEC.03 — сокрытие данных и счётчиков | test_private_profile_history_visible_to_owner_and_confirmed_friend | История оценок и история рецензий проверяются отдельно. Владелец и принятый друг видят один и тот же ответ. Гость и ожидающий подтверждения пользователь получают 404 |
| FR.FRD.01–04 — отправка, входящие, принятие и отклонение заявок, NFR.SEC.02 — права участников | test_only_recipient_can_reject_and_sender_can_resend | Отправитель не может принять или отклонить заявку. Получатель отклоняет, повторная отправка возвращает ту же связь во входящие |
| FR.FRD.06 — список подтверждённых друзей | test_friends_list_only_contains_confirmed_connections | Ожидающая и отклонённая заявки отсутствуют в списке. Подтверждённая связь видна обеим сторонам и исчезает после удаления |
| FR.FRD.07 — поиск пользователей без раскрытия приватных полей | test_user_search_omits_viewer_and_returns_only_public_fields | Поиск по части ника исключает самого пользователя. Для закрытого результата выдаются только username и аватар |
| FR.USER.02 — загрузка аватара, FR.USER.07 — замена и выдача аватара | test_avatar_upload_stores_public_jpeg_and_updates_profile; test_avatar_replacement_removes_previous_local_file; test_avatar_database_failure_preserves_previous_file; test_avatar_rejects_invalid_upload_without_saving; test_missing_public_avatar_returns_not_found | JPEG, PNG и WebP на входе, JPEG на выдаче. Замена файла, сбой БД, повреждённый или слишком большой файл и 404 для неизвестного аватара |

## Рецензии критиков

| Требование / условие | Основная автоматизация | Границы |
|---|---|---|
| BR.04; ручное управление | test_admin_can_manage_public_and_hidden_critic_reviews; test_critic_review_creation_requires_admin; test_critic_review_deletion_requires_admin; test_critic_review_creation_rejects_unknown_movie; test_critic_review_repeated_deletion_returns_not_found | Создание, просмотр, удаление, проверка роли и отсутствующие записи |
| API; дублирование ссылки | test_critic_review_rejects_normalized_duplicate_across_movies | Конфликт между фильмами и откат создания источника и автора |
| FR.CRT.02 — ограничения ручного добавления, BRULE.CRT.03 — рецензии без оценок и вердиктов | test_manual_critic_review_rejects_nyt_and_structured_ratings | Название NYT, URL NYT и каждое из пяти запрещённых полей дают 422. Рецензия и источник не создаются |
| BR.04; публичная выдача | test_public_critic_reviews_filter_language_and_visibility | Язык, статус публикации, активность источника и счётчики |
| FR.CRT.05 — фильтрация рецензий в админке по фильму | test_admin_review_filter_excludes_other_movies_before_counting | Только рецензии выбранного фильма попадают в две страницы и счётчики, включая записи из отключённого источника |
| FR.CRT.04 — архивный импорт NYT | test_nyt_archive_saves_matching_review_and_marks_movie_scanned; test_nyt_archive_marks_empty_result_and_does_not_rescan; test_nyt_archive_defers_movie_without_release_date; test_nyt_archive_retries_movie_after_failed_search; test_nyt_archive_skips_review_already_present_in_database; test_nyt_archive_skips_ambiguous_match_across_catalog | Реальная PostgreSQL и подменённый внешний поиск. Публикация, прогресс, повтор, дубли и неоднозначное сопоставление |
| FR.CRT.04 — ежедневный импорт NYT | test_nyt_daily_import_processes_completed_days_and_scanned_movies; test_nyt_daily_retries_incomplete_day_without_duplicating_saved_page | Два завершённых дня UTC, фильм с завершённым архивным сканом, повтор неполного дня и сохранение последней полностью обработанной даты |
| FR.CRT.04 — лимит запросов и защита от параллельного запуска | test_nyt_429_defers_archive_requests_for_one_day; test_nyt_job_skips_when_another_worker_owns_lease | Пауза после 429 проверяется на управляемых часах. Действующая аренда блокирует второй запуск отдельно для архивной и ежедневной задач |

## Браузерные проверки

Сценарии Playwright запускают приложение в Chromium, а ответы API подставляют в браузере. Команды выполняются из `frontend`.

```powershell
npm.cmd ci
npx.cmd playwright install chromium
npm.cmd run test:e2e
```

| Требование | Сценарий |
|---|---|
| FR.AUTH.01 — длина пароля при регистрации | Frontend отклоняет пароль из 7 или 33 символов Unicode и отправляет пароль из 32 символов вместе с крайними пробелами |
| FR.AUTH.01 — серверная валидация email | Форма передаёт адрес с Unicode перед `@` целиком и показывает ответ `422` для некорректного адреса |
| FR.MOV.09 — восстановление параметров каталога и прокрутки | После открытия фильма и перехода назад восстанавливаются жанр, год, страница и прокрутка |
| FR.CNT.09–10 — редактирование и удаление своей рецензии | Рецензия со второй публичной страницы доступна для редактирования и удаления сразу. После ошибки загрузки возможен повтор |
| FR.CNT.13 — раскрытие рецензий со спойлерами | Кнопка раскрывает одну выбранную рецензию. Другой спойлер остаётся скрытым |
| FR.CNT.13 — своя рецензия со спойлером на странице фильма | Автор сразу видит текст своей рецензии в публичном списке. Текст рецензии другого автора раскрывается по кнопке |
| FR.CNT.13 — спойлеры в профиле (QA-CNT-001) | Гость и авторизованный посетитель раскрывают только выбранную рецензию. Владелец профиля сразу видит текст своих рецензий со спойлерами |
| FR.CRT.05 — фильтрация рецензий в админке | Поиск фильма, применение фильтра, возврат к выдаче всех фильмов |
| FR.CNT.12 — поиск и фильтрация личных списков | Новый поиск сохраняет жанр и запрашивает первую страницу |
| FR.CNT.12 — лимит поиска в личных списках | Frontend передаёт все 200 символов Unicode после удаления крайних пробелов. Запрос из 201 символа отклоняется в форме и при открытии прямой ссылки |
| FR.AUTH.04 — автоматическое обновление access-токена | Два параллельных ответа 401 используют один refresh. Оба исходных запроса повторяются с новым токеном |
| FR.AUTH.04 — восстановление после ошибки обновления | При 503 сохранённый токен остаётся в браузере. Повтор получает новый токен и завершает запрос |
| FR.AUTH.04 — проверка сессии перед повтором | Access другого аккаунта или новой сессии того же аккаунта отменяет повтор и завершает локальную авторизацию |
| FR.AUTH.04 — восстановление вкладки без access | При открытии приложения с пустым `sessionStorage` frontend выполняет refresh и загружает профиль с полученным access |
| FR.FRD.02, FR.FRD.06 — входящие заявки и подтверждённые друзья | Сбой одного списка не блокирует другой. На вкладке с ошибкой список можно загрузить повторно |
| FR.FRD.07 — поиск пользователей по нику | Вставка `@` и ника из 20 символов передаёт в API полный ник. Слишком длинный запрос отклоняется без обрезания |

## Данные и надёжность

| Требование / условие | Основная автоматизация | Границы |
|---|---|---|
| NFR.REL.02; безопасное преобразование ошибок БД | test_database_dependency_returns_safe_503_and_rolls_back | Четыре класса исключений один раз на get_db; rollback и безопасный detail |
| NFR.REL.02; HTTP 503 маршрутов чтения | test_database_read_errors_return_safe_503 | По одному случаю для локального ID, tmdb_id и каталога |
| NFR.REL.02–03; остановка и восстановление PostgreSQL | test_auth_returns_503_during_database_outage_and_recovers; test_movie_reads_recover_after_database_outage; test_discover_stays_available_during_database_outage | Собственный контейнер; те же приложение, клиент и engine; поиск/витрина доступны без БД |
| BRULE.CNT.01,03,05–07; ограничения контента | test_invalid_ratings_are_rejected; test_unique_content_and_multiple_lists | Только ограничения БД; операции API этим не подтверждаются |
| BRULE.FRD.02 и БД; допустимая пара дружбы | test_friendship_cannot_be_self_or_have_unrelated_requester | Проверены self, нормализация пары и принадлежность отправителя; полный сценарий дружбы не проверен |
| БД; согласованность критика и источника | test_critic_source_consistency_and_unknown_author | Не подтверждает BR.04 целиком |
| БД; внешние ключи, каскадное удаление, схема и RLS | test_missing_foreign_key_and_cascade_delete; test_tables_have_rls_and_root_is_available; test_metadata_is_scoped_to_application_schema | Технические ограничения схемы |
| NFR.MAINT.01,03 | Alembic upgrade head; coverage --source=app | Миграции и порог 70% проверяются при полном прогоне |

Дополнительные technical-проверки test_local_movie_read_recovers_after_connection_termination и test_local_movie_read_replaces_dead_idle_connection подтверждают детали пула. Smoke test_database_auth_with_rollback диагностирует выбранное окружение. Они не дублируются в обязательной матрице пользовательских сценариев.

## Оставшиеся пробелы MVP

- Нагрузочные требования, перезапуск процесса backend, сохранность Docker volume и отсутствие секретов во всех компонентах остаются отдельными проверками.
