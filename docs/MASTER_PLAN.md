# MASTER_PLAN — Букер

## Очередь технического MVP · 22 декабря 2026

База — `origin/master` на `017f3a57ef833e353314d401fd733eea49ddd2d5`. Реестр [135 задач](PROJECT_CHECKLIST.md) содержит 89 DONE, 4 IN PROGRESS, 10 TODO, 27 BLOCKED и 5 DEFERRED. По количеству это 65,93%. [Взвешенные результаты](PROJECT_PROGRESS.md) составляют 61,00% для полного запуска, 56,00% для технического MVP и 35,00% для дизайна.

**DONE на базе.** PR #20 и #27–33 уже объединены. Сохраняем hold с TTL, серверную цену и права, требования публикации (в том числе календарь ≥30 дней), кабинеты и утверждённую IA. [Основной CI](https://github.com/yaacab/booker/actions/runs/42041135335) прошёл 5 из 5 проверок, включая ограниченный набор browser-сценариев из `playwright.support-isolated.config.ts`. При проверке главная bukergo.ru вернула HTTP 200. Версия работающего сервиса и сквозной путь пользователя требуют отдельных доказательств.

| Порядок | Что сделать один раз | Доказательство для приёмки |
|---|---|---|
| 1 · CI | Перенести решение из конфликтующего PR #21 на текущий master. В [ночном запуске](https://github.com/yaacab/booker/actions/runs/50775036459) Playwright пытался запустить отсутствующий Python. | Запуск самого e2e-smoke на SHA ветки, четыре исходных файла сценариев, обязательный доступ к тестовому API. После интеграции проверить следующий плановый запуск. |
| 2 · ART-07, параллельно с CI | Исправить переход «К публикации» из черновика. Кнопка должна показать элементы управления, решение о публикации принимает пользователь. | Воспроизведение на исходной версии, проверка видимости и отсутствия запроса на изменение публикации, CI. Полный перенос ART-07 остаётся в работе. |
| 3 · REL-STAGING-HOST → REL-STAGING | Подготовить изолированный пакет. Получить адрес отдельной машины, пользователя, порт и ссылку на ключ, привязку DNS, регион и образ ОС по [карточке ввода](ops/STAGING_HOST_INTAKE_2026-11-05.md). | Проверить назначение узла, ограничение доступа и тестовые интеграции до передачи исходников. Зафиксировать точный SHA, исходную схему, резервную копию БД и uploads, восстановление и откат. |
| 4 · Принять технический путь | Одно восстановление для T10/O05, один замер каталога для T09/P07, одна проверка изоляции для T11/S07, один мобильный сценарий для T12/P06 и одна проверка оповещения/восстановления для T13/O06. | Записать SHA, тестовые роли, наблюдаемый результат и артефакт для каждого критерия. Включить отклонённый доступ, конкурирующий hold, поддержку и проверку публикации на границе 30 дней. |
| 5 · Восстановление доступа | T07/S06 зависят от OWN-TWO-APPROVER и OWN-SMTP/REL-SMTP. | Два раздельных утверждающих, доставка тестового письма и проверенный путь восстановления. |

**Параллельные работы.** Продолжать согласованный функциональный участок Artist vNext по существующим маршрутам. V04, V05/D03, V06/D05, V07/D06 и V08 сверяются с отдельным дизайн-проектом, согласованием motion и приёмкой на устройствах. AUTH-04 и MSG-03 ждут данных внешних провайдеров. Черновики #16, #17, #19, #22–26 сравниваются по конкретному дефекту и diff к master до переноса. Ранее закрытые функции повторно в очередь не включаются.

**Отдельные внешние ворота.** LEG-03/04 и M06 требуют оператора и юриста. M07/M08, PAY-05/06 и денежная часть SUP-03 требуют решения партнёра. O07/O08 требуют разрешения на конкретное окружение и версию, O09 — реального пилота. ARCH-04 зависит от выбора фактической БД. Владельцам этих направлений передаются соответствующие результаты отдельно от закрытого технического пилота.

### Доказательства текущего среза

- **PR #36 / CI DONE.** [PR #36](https://github.com/yaacab/booker/pull/36), SHA `ee0f4849cacf269a648526ba390b0e42fbf0cb82`: [CI run 51126548312](https://github.com/yaacab/booker/actions/runs/51126548312) — 5/5 jobs success; API — 879 PASS, 16 SKIP. Оба dependency audit gate прошли. Эти проверки подтверждают состояние указанного SHA, не интеграцию в master.
- **PR #37 / smoke DONE.** [PR #37](https://github.com/yaacab/booker/pull/37), SHA `7935f5e55d267a4b286ed253d76a53ff07899d72`: [обычный CI 51208424344](https://github.com/yaacab/booker/actions/runs/51208424344) — 5/5 success; [ручной e2e-smoke 51208423847](https://github.com/yaacab/booker/actions/runs/51208423847) — 15 passed, 0 skipped, `E2E_REQUIRE_API=1`. PR остаётся открытым.
- **PR #35 / CTA DONE, ART-07 IN PROGRESS.** [PR #35](https://github.com/yaacab/booker/pull/35), SHA `941c70be2c34b165802bf0a24d94ee07fe888a0a`: [CI run 51213890533](https://github.com/yaacab/booker/actions/runs/51213890533) — 5/5 success. В [логах job 158187735482](https://github.com/yaacab/booker/actions/runs/51213890533/job/158187735482) CTA owner прошёл `[2/5]`, viewer `[3/5]`; четыре проверки PASS и один staff-recovery SKIP в общем наборе, отдельный staff-recovery — 1 PASS. CTA закрыт 2/2; полный ART-07 остаётся в работе. PR остаётся открытым.
- **Закрытый staging / BLOCKED.** В [карточке ввода](ops/STAGING_HOST_INTAKE_2026-11-05.md) не заполнены host/access/DNS; внешняя приёмка не проводилась. Локальная test-репетиция SQLite дошла до `c13a45b67c89`: backup и восстановленные DB/uploads присутствуют в `/tmp/booker-stage-dec22.cSZ6ma`, manifest фиксирует схему и marker, backup status `ok`. Preflight — 22/23: проверка PID ошибочно приняла pytest за staging-процесс. Это локальное свидетельство не заменяет staging; gate остаётся заблокирован до получения данных хоста и доступа, исправления PID-проверки и фактической внешней приёмки.

**Итог серии:** 5 DONE, 1 BLOCKED. PR #35, #36 и #37 открыты; merge и production readiness не подтверждены. После отдельно одобренной интеграции нужно проверить следующий scheduled run на master. Счётчики остаются 89/135, взвешенные оценки — 61,00% / 56,00% / 35,00%; незакрытых gates не начислять.

## Актуальное дополнение · 24–25 декабря 2026

Это отдельный срез поверх сохранённого ниже журнала. Он собирает уже выполненные проверки, но не закрывает критерии реестра и не меняет его баллы.

- **Кандидат PR #50.** База `master` `017f3a57ef833e353314d401fd733eea49ddd2d5`, head `aa1d15b463851f8aa9290c4332042a5429089c57`; 23 коммита, 33 пути. [Обычный CI](https://github.com/yaacab/booker/actions/runs/51537033106) на точном head — 5/5: API 883 PASS / 16 SKIP, web 72 PASS, e2e-critical 4 PASS / 1 SKIP, отдельный staff recovery 1 PASS. [Полный smoke](https://github.com/yaacab/booker/actions/runs/51723602471) на том же SHA с `E2E_REQUIRE_API=1` — 19 PASS / 0 SKIP. Оба запуска используют изолированное CI-окружение с loopback и тестовыми зависимостями; это не staging и не production.
- **Локальные и браузерные свидетельства PR #39–45.** [PR #39](https://github.com/yaacab/booker/pull/39), head `700009a7035a0d4c71c7df091882d3a53b52f538`: synthetic SQLite backup/restore, `integrity_check=ok`, `foreign_key_check=0`, маркер совпал, локальный RTO 0,591 с. [PR #42](https://github.com/yaacab/booker/pull/42) фиксирует PID safety retest — 36/36 на каждом из двух Python runtime. [PR #40](https://github.com/yaacab/booker/pull/40), `a70745df30b8f7a1ad6f2ec21b42044345c9587c`: synthetic каталог → quick request API → карточка во входящих артиста, smoke 16 PASS / 0 SKIP. [PR #41](https://github.com/yaacab/booker/pull/41), `7294d99b80c9b498c7d708f372772929742ab899`: локально измеренный контраст подписи вырос с 2,50–2,75:1 до 5,04–5,54:1.
- **Локальные критерии T09/P07 и T12/P06.** В сводном [PR #42](https://github.com/yaacab/booker/pull/42), head `7294d99b80c9b498c7d708f372772929742ab899`, [CI run 51478403246](https://github.com/yaacab/booker/actions/runs/51478403246) — 5/5. Synthetic benchmark: 24/100 профилей, median 9,26/11,03 ms, SQL 8/7; мобильный сценарий 390×844 — 2/2. Это локальные SQLite/browser измерения, не staging p95 и не основание закрыть P07 или P06.
- **Повтор оффера и отзыв гостевого доступа.** [PR #43](https://github.com/yaacab/booker/pull/43), `f6340ea6a2255266d03939c9c5036060c090fea7`, и [PR #44](https://github.com/yaacab/booker/pull/44), `d8546edd511c3c92805d3eefe76b85518cbc1f5e`: после synthetic 503 повтор сохраняет сумму оффера и оставляет ровно одну сделку. [PR #45](https://github.com/yaacab/booker/pull/45), `bb70cbb3278a9f4f24fd595d4aabe96f654df989`: отзыв между двумя организациями даёт гостю 404 и `no-store`; [smoke run 51509598487](https://github.com/yaacab/booker/actions/runs/51509598487) — 19 PASS / 0 SKIP на этом предыдущем head.
- **Неизвестный источник мониторинга.** [PR #47](https://github.com/yaacab/booker/pull/47), `7c736525288ad15c69e02fe27320393f2c14a89c`, — 8 профильных тестов; [PR #48](https://github.com/yaacab/booker/pull/48), `5393a78168e48012a5642fb6ab16566ac5576c26`, — 9; [PR #49](https://github.com/yaacab/booker/pull/49), `aa1d15b463851f8aa9290c4332042a5429089c57`, — 10. HTTP, DB и backup/evidence проверки синтетические и локальные.
- **PR #52–56 / узкие изменения.** [PR #52](https://github.com/yaacab/booker/pull/52) уточняет архивные действия и сохраняет контекст связанного запроса; [PR #53](https://github.com/yaacab/booker/pull/53) добавляет проверку границы публикации; [PR #54](https://github.com/yaacab/booker/pull/54) проверяет разрешение родителей staging-пути через symlink; [PR #55](https://github.com/yaacab/booker/pull/55) показывает только поддерживаемые фильтры услуг и сохраняет дату события после сброса; [PR #56](https://github.com/yaacab/booker/pull/56) проверяет конкуренцию двух браузерных сессий за hold и восстановление проигравшего. Все пять — открытые draft PR и входят в следующий агрегированный кандидат; их локальные и CI свидетельства не подтверждают внешнее окружение.
- **Кандидат PR #57.** [PR #57](https://github.com/yaacab/booker/pull/57), base `master` `017f3a57ef833e353314d401fd733eea49ddd2d5`, head `deab8ea0b3fa24f6aad58fa84ba2c63a5f765a15`, 31 коммит и 38 файлов. [CI run 51770925148](https://github.com/yaacab/booker/actions/runs/51770925148) на точном head — 5/5 jobs success: API 885 PASS / 16 SKIP, web 72/72 unit PASS, lint/build/secret gates PASS, e2e-critical 5 PASS / 1 reserved SKIP и отдельный staff recovery 1 PASS. [Ручной e2e-smoke 51770972579](https://github.com/yaacab/booker/actions/runs/51770972579) на том же SHA — 21 PASS / 0 SKIP, `E2E_REQUIRE_API=1`. CI использовал тестовые loopback-сервисы, synthetic SQLite и тестовые интеграции. Этот кандидат не доказывает staging, PostgreSQL на staging или production DB, внешнюю приёмку либо deploy.

**Границы.** Не подтверждены внешний staging, PostgreSQL на staging, физические устройства, юридические и платёжные документы, SMTP и партнёрские условия. CI и smoke выше — изолированные тестовые прогоны, а не staging или production.

**Следующая безопасная задача.** Для подготовки к критериям T09/P07 повторить существующий `infra/catalog_bench_local.py` на точном candidate SHA с несколькими размерами синтетического каталога и фиксированным числом раундов; сохранить JSON-замеры и SQL counts как локальное сравнение. Это не закрывает T09/P07: для приёмки по-прежнему нужны фактический staging supply, EXPLAIN выбранного движка и mobile HAR после появления доступного staging.

Реестр остаётся 89/135; взвешенные оценки не меняются: 61,00% полного запуска, 56,00% технического MVP и 35,00% дизайна. Открытые или ожидающие внешних ворот критерии баллов не добавляют.

## Исторический журнал плана v2.0

Источник правды по продукту: [CONTRACT.md](product/CONTRACT.md). Этот файл — **журнал выполнения** плана v2.0. Не редактировать `.cursor/plans/`.

**Prod:** bukergo.ru · **master baseline:** `afcdfd5` (Event Studio Map v1)

---

## Definition of Done

- [x] Все выполнимые P0/P1 закрыты или помечены BLOCKED с причиной (инженерия; ops/runtime p0-prod-infra — в [PROD_INFRA.md](ops/PROD_INFRA.md))
- [x] `make lint`, `make test-api`, `make web-build`, E2E — зелёные (Tick 11: 95 passed, lint ok, web-build ok, E2E 15 passed)
- [x] Нет критических mock/stub на основном пользовательском пути (stub-платежи допустимы до гейта U5)
- [x] Итоговый PR создан — [#14](https://github.com/yaacab/booker/pull/14)

---

## P0 — блокеры paid pilot

| ID | Задача | Статус | Доказательство |
|----|--------|--------|----------------|
| p0-contract-v2 | Product Contract v2 (ICP, state machines, monetization, «не строим») | **done** | `848c02a` — CONTRACT.md, BLUEPRINT.md |
| p0-legal-289 | Юрпакет + 289-ФЗ, OPERATOR.md, РКН, гейт U5 | **EXTERNAL_BLOCKED** | Нужны реквизиты оператора и письмо юриста; см. [OPERATOR.md](legal/OPERATOR.md) |
| p0-payment-partner | Платёжный партнёр (term sheet, 54-ФЗ, sandbox) | **EXTERNAL_BLOCKED** | Выбор партнёра — решение человека; см. [PAYMENTS_SHORTLIST.md](legal/PAYMENTS_SHORTLIST.md) |
| p0-prod-infra | Postgres, backups, restore drill, RU hosting audit | **done** | Alembic `a44d171`, backup/restore scripts, deploy cron; чеклисты RU audit + Postgres cutover в [PROD_INFRA.md](ops/PROD_INFRA.md). **Ops/runtime:** cron verify, prod backup, staging restore drill, cutover |
| p0-security | Authz matrix, rate limits, 2FA prod, file scan | **done** | rate limits all surfaces; ClamAV → **EXTERNAL_BLOCKED** (prod object storage) |

---

## P1 — product + ops до PMF

| ID | Задача | Статус | Доказательство |
|----|--------|--------|----------------|
| p1-payment-adapter | Payment adapter после партнёра | **EXTERNAL_BLOCKED** | Зависит от p0-payment-partner |
| p1-analytics | Taxonomy + dashboards + client events | **done** | taxonomy `53f6ddb`, funnel/liquidity/leakage dashboards |
| p1-supply-console | C1–C6 + iCal, completeness, templates | **done** | vacation mode `dffea8d`; iCal `071d5bc` |
| p1-event-day | Critical path, replacement, offline pack | **done** | check-in/out `bc72c59`; replacement `4f3a4cb`; offline-pack `88b2719` |
| p1-founding-supply | 80–150 профилей + 10 площадок | **EXTERNAL_BLOCKED** | Операционная задача, не код |
| p1-demand-pilots | 10→30→80 deals, case studies | **EXTERNAL_BLOCKED** | Операционная задача, не код |

### UI-хвосты supply console (C1–C6)

| ID | Задача | Статус | Commit |
|----|--------|--------|--------|
| C1 | Редактор состава `/events/[id]` | **done** | af2bf06 |
| C2 | UI Service | **done** | af2bf06 |
| C3 | Создание залов | **done** | af2bf06 |
| C4 | Верификация venues в админке | **done** | af2bf06 |
| C5 | confirm_another_workspace | **done** | af2bf06 |
| C6 | Analytics + e2e flow | **done** | d1bdbe3 |

### P2 polish (merged)

| PR | Фича | Статус |
|----|------|--------|
| #10 | Deal Room «Сводка» | **done** |
| #11 | Event-day ops MVP | **done** |
| #12 | Admin funnel metrics | **done** |
| #13 | Event Studio Map v1 | **done** |

---

## P2 / P3 — backlog

| ID | Задача | Статус |
|----|--------|--------|
| p2-b2b-venue-saas | B2B workspace, venue depth, supply SaaS | backlog (после 10 сделок) |
| p3-next-city | Второй город | backlog (city gate 3 мес) |

---

## Журнал выполнения

- 2026-08-31 · **p0-contract-v2** · `848c02a` · `docs/product/CONTRACT.md`, `docs/product/BLUEPRINT.md`, `docs/MASTER_PLAN.md` · journal start
- 2026-08-31 · **p0-security** · `1610998` · AUTHZ_MATRIX, rate_limit auth/webhook, tests · `make test-api` 56 passed, `make lint` ok
- 2026-08-31 · **p0-prod-infra** · `85cc979` · PROD_INFRA plan, backup-booker.sh · plan only
- 2026-08-31 · **p1-analytics** · `8bdf1b3` · client events API + trackClientEvent · `make test-api` 59 passed, `make web-build` ok
<!-- commits below added by execution loop -->
- 2026-08-31 · **p0-security** · `4cdf7d8` · 2FA enforce, file_scan, attachments API · `make test-api` 66 passed, lint ok
- 2026-08-31 · **p0-prod-infra** · `03ac1b1` · restore-drill.sh, cron example · script smoke via pytest suite
- 2026-08-31 · **p1-analytics** · `f89ccf3` · client.event metrics + search/deal tracking · E2E 13 passed, web-build ok
- 2026-08-31 · **p1-supply-console** · `eb96f43` · supply-completeness API + cabinet · `make test-api` 69 passed
- 2026-08-31 · **p1-event-day** · `88b2719` · offline-pack export · test_offline_pack
- 2026-09-01 · **p0-prod-infra** · `dab06a9` · backup cron on deploy
- 2026-09-01 · **p1-analytics** · `f23f349` · by_event metrics + analytics rate limit · 70 tests
- 2026-09-01 · **p1-event-day** · `6a39426` · replacement CTA in Control Room
- 2026-09-01 · **p1-supply-console** · `881626d` · service templates API + cabinet
- 2026-09-01 · **p0-prod-infra** · `3a1e60f` · restore-drill smoke test
- 2026-09-01 · **p0-security** · `4c07316` · admin TOTP enable + page.view · 73 tests
- 2026-09-01 · **p1-supply-console** · `071d5bc` · iCal busy import API + cabinet · `make test-api` 77 passed, lint ok
- 2026-09-01 · **p1-event-day** · `4f3a4cb` · replacement plan API, booking cancel, catalog exclude, Control Room panel · `make test-api` 80 passed, lint ok
- 2026-09-01 · **p1-supply-console** · `dffea8d` · vacation mode API + cabinet · `make test-api` 85 passed, lint ok
- 2026-09-01 · **p1-event-day** · `bc72c59` · check-in/out API + Control Room day panel · `make test-api` 90 passed, lint ok
- 2026-09-01 · **p0-prod-infra** · `a8b8a5b` · journal Alembic baseline · `make test-api` 92 passed, lint ok
- 2026-09-01 · **p1-analytics** · `53f6ddb` · cabinet/studio taxonomy + funnel/liquidity/leakage dashboards · `make test-api` 94 passed, lint ok
- 2026-09-01 · **p0-security** · `a7ba5dc` · upload/admin/messaging rate limits; ClamAV EXTERNAL_BLOCKED · `make test-api` 95 passed, lint ok
- 2026-09-01 · **p0-prod-infra** · `ed0be4f` · PROD_INFRA RU hosting audit + Postgres cutover checklists · test-api 95, lint ok, web-build ok, E2E 15 · ops/runtime only remains
- 2026-09-01 · **web-build** · `d895b80` · admin funnel metric row type fix · web-build green
- 2026-09-01 · **tick-12** · engineering complete · branch `feat/master-plan-execution` PR-ready (+28 commits); DoD закрыт — PR [#14](https://github.com/yaacab/booker/pull/14) · pre-PR checks: test-api 95 passed (1 skipped), lint ok, web-lint ok, web-build ok, E2E 15 passed
