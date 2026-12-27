# MASTER_PLAN — Букер

## Очередь технического MVP · 25 декабря 2026

База — `origin/master` на `017f3a57ef833e353314d401fd733eea49ddd2d5`. Реестр [135 задач](PROJECT_CHECKLIST.md) содержит 89 DONE, 4 IN PROGRESS, 10 TODO, 27 BLOCKED и 5 DEFERRED. По количеству это 65,93%. [Взвешенные результаты](PROJECT_PROGRESS.md) составляют 61,00% для полного запуска, 56,00% для технического MVP и 35,00% для дизайна.

**DONE на базе.** PR #20 и #27–33 уже объединены. Сохраняем hold с TTL, серверную цену и права, требования публикации (в том числе календарь ≥30 дней), кабинеты и утверждённую IA. [Основной CI](https://github.com/yaacab/booker/actions/runs/42041135335) прошёл 5 из 5 проверок, включая ограниченный набор browser-сценариев из `playwright.support-isolated.config.ts`. При проверке главная bukergo.ru вернула HTTP 200. Версия работающего сервиса и сквозной путь пользователя требуют отдельных доказательств.

| Порядок | Что сделать один раз | Доказательство для приёмки |
|---|---|---|
| 1 · CI | Проверить обозримый кандидат на точном SHA; не смешивать CI на feature-ветке с интеграцией в master. | Для draft [PR #66](https://github.com/yaacab/booker/pull/66) стандартный CI, PostgreSQL CI и e2e-smoke прошли на одном SHA. После отдельного решения об интеграции проверить следующий плановый запуск на master. |
| 2 · ART-07, параллельно с CI | Исправить переход «К публикации» из черновика. Кнопка должна показать элементы управления, решение о публикации принимает пользователь. | Воспроизведение на исходной версии, проверка видимости и отсутствия запроса на изменение публикации, CI. Полный перенос ART-07 остаётся в работе. |
| 3 · REL-STAGING-HOST → REL-STAGING | Подготовить изолированный пакет. Получить адрес отдельной машины, пользователя, порт и ссылку на ключ, привязку DNS, регион и образ ОС по [карточке ввода](ops/STAGING_HOST_INTAKE_2026-11-05.md). | Проверить назначение узла, ограничение доступа и тестовые интеграции до передачи исходников. Зафиксировать точный SHA, исходную схему, резервную копию БД и uploads, восстановление и откат. |
| 4 · Внешняя приёмка | После предоставления отдельного staging: восстановить выбранную БД и uploads (T10/O05), измерить фактический supply и сохранить EXPLAIN/mobile HAR (T09/P07), проверить межорганизационные роли и вложения (T11/S07), пройти роли на физических устройствах (T12/P06), проверить реальные alerts и восстановление (T13/O06). | Зафиксировать точный SHA, тестовые роли, наблюдаемый результат и артефакт для каждого критерия. Локальные и CI прогоны ниже не закрывают staging-ворота. |
| 5 · Восстановление доступа | T07/S06 зависят от OWN-TWO-APPROVER и OWN-SMTP/REL-SMTP. | Два раздельных утверждающих, доставка тестового письма и проверенный путь восстановления. |

**Параллельные работы.** Продолжать согласованный функциональный участок Artist vNext по существующим маршрутам. V04, V05/D03, V06/D05, V07/D06 и V08 принимаются согласно [метод приёмки рабочей версии](design/CURRENT_BUILD_ACCEPTANCE_CROSSWALK_2026-12-28.md) (утверждено 28.12.2026); полный scope, motion, приёмка на устройствах и staging сохраняются. AUTH-04 и MSG-03 ждут данных внешних провайдеров. Черновики #16, #17, #19, #22–26 сравниваются по конкретному дефекту и diff к master до переноса. Ранее закрытые функции повторно в очередь не включаются.

**Отдельные внешние ворота.** LEG-03/04 и M06 требуют оператора и юриста. M07/M08, PAY-05/06 и денежная часть SUP-03 требуют решения партнёра. O07/O08 требуют разрешения на конкретное окружение и версию, O09 — реального пилота. ARCH-04 зависит от выбора фактической БД. Владельцам этих направлений передаются соответствующие результаты отдельно от закрытого технического пилота.

### Доказательства текущего среза

- **PR #36 / CI DONE.** [PR #36](https://github.com/yaacab/booker/pull/36), SHA `ee0f4849cacf269a648526ba390b0e42fbf0cb82`: [CI run 51126548312](https://github.com/yaacab/booker/actions/runs/51126548312) — 5/5 jobs success; API — 879 PASS, 16 SKIP. Оба dependency audit gate прошли. Эти проверки подтверждают состояние указанного SHA, не интеграцию в master.
- **PR #37 / smoke DONE.** [PR #37](https://github.com/yaacab/booker/pull/37), SHA `7935f5e55d267a4b286ed253d76a53ff07899d72`: [обычный CI 51208424344](https://github.com/yaacab/booker/actions/runs/51208424344) — 5/5 success; [ручной e2e-smoke 51208423847](https://github.com/yaacab/booker/actions/runs/51208423847) — 15 passed, 0 skipped, `E2E_REQUIRE_API=1`. PR остаётся открытым.
- **PR #35 / CTA DONE, ART-07 IN PROGRESS.** [PR #35](https://github.com/yaacab/booker/pull/35), SHA `941c70be2c34b165802bf0a24d94ee07fe888a0a`: [CI run 51213890533](https://github.com/yaacab/booker/actions/runs/51213890533) — 5/5 success. В [логах job 158187735482](https://github.com/yaacab/booker/actions/runs/51213890533/job/158187735482) CTA owner прошёл `[2/5]`, viewer `[3/5]`; четыре проверки PASS и один staff-recovery SKIP в общем наборе, отдельный staff-recovery — 1 PASS. CTA закрыт 2/2; полный ART-07 остаётся в работе. PR остаётся открытым.
- **Закрытый staging / BLOCKED.** В [карточке ввода](ops/STAGING_HOST_INTAKE_2026-11-05.md) не заполнены host/access/DNS; внешняя приёмка не проводилась. Локальная test-репетиция SQLite дошла до `c13a45b67c89`: backup и восстановленные DB/uploads присутствуют в `/tmp/booker-stage-dec22.cSZ6ma`, manifest фиксирует схему и marker, backup status `ok`. Preflight — 22/23: проверка PID ошибочно приняла pytest за staging-процесс. Это локальное свидетельство не заменяет staging; gate остаётся заблокирован до получения данных хоста и доступа, исправления PID-проверки и фактической внешней приёмки.

**Итог серии:** 5 DONE, 1 BLOCKED. PR #35, #36 и #37 открыты; merge и production readiness не подтверждены. После отдельно одобренной интеграции нужно проверить следующий scheduled run на master. Счётчики остаются 89/135, взвешенные оценки — 61,00% / 56,00% / 35,00%; незакрытых gates не начислять.

## Актуальное дополнение · 25 декабря 2026

Это отдельный срез поверх сохранённого ниже журнала. Он собирает уже выполненные проверки, но не закрывает критерии реестра и не меняет его баллы.

- **Кандидат PR #50.** База `master` `017f3a57ef833e353314d401fd733eea49ddd2d5`, head `aa1d15b463851f8aa9290c4332042a5429089c57`; 23 коммита, 33 пути. [Обычный CI](https://github.com/yaacab/booker/actions/runs/51537033106) на точном head — 5/5: API 883 PASS / 16 SKIP, web 72 PASS, e2e-critical 4 PASS / 1 SKIP, отдельный staff recovery 1 PASS. [Полный smoke](https://github.com/yaacab/booker/actions/runs/51723602471) на том же SHA с `E2E_REQUIRE_API=1` — 19 PASS / 0 SKIP. Оба запуска используют изолированное CI-окружение с loopback и тестовыми зависимостями; это не staging и не production.
- **Локальные и браузерные свидетельства PR #39–45.** [PR #39](https://github.com/yaacab/booker/pull/39), head `700009a7035a0d4c71c7df091882d3a53b52f538`: synthetic SQLite backup/restore, `integrity_check=ok`, `foreign_key_check=0`, маркер совпал, локальный RTO 0,591 с. [PR #42](https://github.com/yaacab/booker/pull/42) фиксирует PID safety retest — 36/36 на каждом из двух Python runtime. [PR #40](https://github.com/yaacab/booker/pull/40), `a70745df30b8f7a1ad6f2ec21b42044345c9587c`: synthetic каталог → quick request API → карточка во входящих артиста, smoke 16 PASS / 0 SKIP. [PR #41](https://github.com/yaacab/booker/pull/41), `7294d99b80c9b498c7d708f372772929742ab899`: локально измеренный контраст подписи вырос с 2,50–2,75:1 до 5,04–5,54:1.
- **Локальные критерии T09/P07 и T12/P06.** На PR #57, SHA `deab8ea0b3fa24f6aad58fa84ba2c63a5f765a15`, локальный synthetic catalog benchmark выполнен по 20 раундов для 24/100/150 записей (60 наблюдений): p95 8,88/9,48/9,22 ms, SQL 8/7/7. Это локальная API latency и число SQL-запросов, не browser latency и не staging p95/EXPLAIN на реальном supply. Мобильные browser checks ниже — эмуляция viewport, не физические устройства; T09/P07 и T12/P06 остаются открыты до внешней приёмки.
- **Повтор оффера и отзыв гостевого доступа.** [PR #43](https://github.com/yaacab/booker/pull/43), `f6340ea6a2255266d03939c9c5036060c090fea7`, и [PR #44](https://github.com/yaacab/booker/pull/44), `d8546edd511c3c92805d3eefe76b85518cbc1f5e`: после synthetic 503 повтор сохраняет сумму оффера и оставляет ровно одну сделку. [PR #45](https://github.com/yaacab/booker/pull/45), `bb70cbb3278a9f4f24fd595d4aabe96f654df989`: отзыв между двумя организациями даёт гостю 404 и `no-store`; [smoke run 51509598487](https://github.com/yaacab/booker/actions/runs/51509598487) — 19 PASS / 0 SKIP на этом предыдущем head.
- **Неизвестный источник мониторинга.** [PR #47](https://github.com/yaacab/booker/pull/47), `7c736525288ad15c69e02fe27320393f2c14a89c`, — 8 профильных тестов; [PR #48](https://github.com/yaacab/booker/pull/48), `5393a78168e48012a5642fb6ab16566ac5576c26`, — 9; [PR #49](https://github.com/yaacab/booker/pull/49), `aa1d15b463851f8aa9290c4332042a5429089c57`, — 10. HTTP, DB и backup/evidence проверки синтетические и локальные.
- **PR #52–56 / узкие изменения.** [PR #52](https://github.com/yaacab/booker/pull/52) уточняет архивные действия и сохраняет контекст связанного запроса; [PR #53](https://github.com/yaacab/booker/pull/53) добавляет проверку границы публикации; [PR #54](https://github.com/yaacab/booker/pull/54) проверяет разрешение родителей staging-пути через symlink; [PR #55](https://github.com/yaacab/booker/pull/55) показывает только поддерживаемые фильтры услуг и сохраняет дату события после сброса; [PR #56](https://github.com/yaacab/booker/pull/56) проверяет конкуренцию двух браузерных сессий за hold и восстановление проигравшего. Их изменения включены в стек кандидата PR #66; локальные и CI свидетельства не подтверждают внешнее окружение.
- **Узкие изменения PR #61–65.** [PR #61](https://github.com/yaacab/booker/pull/61): keyboard offer flow в Chromium viewport 320 и 390 — по 1/1; отдельный customer→artist путь при 320 — 1/1 локально, восемь viewport screenshots/checks — предыдущий PR #60. Это не физические устройства. [PR #62](https://github.com/yaacab/booker/pull/62): acting-organization attachment/AV/cancellation matrix — 30 PASS. [PR #63](https://github.com/yaacab/booker/pull/63): неизвестный status источника мониторинга сохраняет alert — 11/11. [PR #64](https://github.com/yaacab/booker/pull/64): mixed artist/venue pagination с guest/multi-hall/busy фильтрами — 11/11. [PR #65](https://github.com/yaacab/booker/pull/65): artist SSR forward/sparse pagination — 2/2; существующий customer request и artist/service filters — 3/3; web unit 72/72 и TypeScript PASS. Все browser проверки синтетические и локальные.
- **Интеграционный кандидат PR #66.** [PR #66](https://github.com/yaacab/booker/pull/66), base `master` `017f3a57ef833e353314d401fd733eea49ddd2d5`, exact head `a23ee2b9a223cea8068e8454f8b643d4f2201053`, 40 commits и 45 файлов от master. Между PR #60 (`ea2865c5c77ea9391318492893ef30b6be0e883d`) и кандидатом — ровно 8 путей из PR #61–65; PR #64 pagination test и два изменённых web-файла PR #65 проверены по совпадающим Git blob SHA.
  - [Standard CI run 51822147355](https://github.com/yaacab/booker/actions/runs/51822147355) на exact head: 5/5 jobs success; API 890 PASS, 17 SKIP, 1 Starlette deprecation warning; web 72/72 unit, lint/build/source gates PASS; e2e-critical 5 PASS + 1 reserved SKIP; отдельный staff recovery 1 PASS.
  - [PostgreSQL CI run 51822147392](https://github.com/yaacab/booker/actions/runs/51822147392): 16 marked PostgreSQL + 8 harness/restore-contract tests, 24 PASS, 0 SKIP на ephemeral CI PostgreSQL 16. Это CI test, не operational/staging restore.
  - [E2E smoke run 51822207685](https://github.com/yaacab/booker/actions/runs/51822207685): 21 PASS, 0 SKIP, `E2E_REQUIRE_API=1`; только loopback, disposable synthetic SQLite, payment stub и disabled email. PR #66 остаётся draft; CI/smoke не означают merge, deploy или staging acceptance.

**Открытые ворота.** Для staging всё ещё нужны конкретные host/IP, доступ/SSH и DNS; адрес не задан. На staging не проверены выбранный реальный engine и DB+uploads restore/rollback, supply-based p95/EXPLAIN и mobile HAR, межорганизационная AV/retention изоляция, nginx/systemd/cron/alerts и роли на физических устройствах. PostgreSQL CI #51822147392 — ephemeral CI PG16 только. Юридическое утверждение, подтверждение платёжного партнёра, live payments и реальная SMTP delivery не выполнены; production approval/deploy не выполнялись. CI и browser smoke выше — тестовые доказательства точного SHA, не staging или production.

## Актуальное дополнение · 26 декабря 2026

Сводка фиксирует проверяемые результаты, не закрывает критерии реестра и не меняет баллы.

- **Единый candidate PR #73** основан на master `017f3a57ef833e353314d401fd733eea49ddd2d5`, head `028d1b94a8796c78bfb7e4cf121120043cfb3694`, 47 commits / 47 paths. [Standard CI run 51864350440](https://github.com/yaacab/booker/actions/runs/51864350440) — 5/5 jobs: API 890 PASS / 17 SKIP / 1 warning, web 72/72, critical E2E 5 PASS + 1 reserved skip, staff recovery 1 PASS. [PostgreSQL CI run 51864350436](https://github.com/yaacab/booker/actions/runs/51864350436) — 24 PASS / 0 SKIP on ephemeral PostgreSQL 16. [Smoke run 51864292329](https://github.com/yaacab/booker/actions/runs/51864292329) — 21 main smoke plus 2 artist-pagination E2E passed, no skips.
- **PR #68–70:** PG restore monitor asserts an unverified PostgreSQL restore stays `unknown` and warning-visible. It did not perform an operational restore. Smoke surfaced a Playwright worker restart fixture collision. The fixture now reuses the full 541 synthetic records, tariffs, slots and matching metadata, and fails closed on partial or mismatched data. Local isolated development runs passed 8/8 (four runs of two scenarios across original/reused and fresh/reused synthetic DBs).
- **PR #71–72:** artist pagination and recovery use document navigation after production-build E2E evidence showed client navigation retained the old URL and 24 cards while cursor API and direct navigation returned 2. Local production runs passed 2/2 twice on parent source `a05d84dcfe3c22c14154d3f6c5cd3ab5c3dfcf1e`. Mobile browser checks at 320×720 and 390×844 were viewport emulation, 2/2 each, with scroll width equal to viewport width. These are not physical-device or staging results.
- Staging, PostgreSQL operations restore, real supply measurement, physical-device acceptance, legal approval, SMTP and payment readiness remain unverified. Registry counts and weighted progress remain 89/135, 61.00% / 56.00% / 35.00%.

**Проверки 26.12 (локальные и CI, не staging).** PR #75: L01, 100 synthetic profiles/venues, 98 eligible IDs, 20 измерений first/next: p95 66,672/15,377 мс, SQL 15/11; отрицательные проверки завершаются ненулевым кодом. PR #76: L02, зафиксирован [контракт восстановления](ops/PG_OPERATIONAL_RESTORE_CONTRACT_2026-12-26.md). PR #78–81: независимо проверены локальные уведомления о споре, сбор и проверка snapshot/dump/archive/target/evidence; объединённые локальные прогоны 234 PASS / 1 opt-in SKIP на `5731c2b041257d8decffddb2481c819a895001b6`. PR #78 ранее прошёл полный CI 5/5, API 936 PASS / 17 SKIP, smoke 23/23, PG 24/24.

- **PR #82 exact `10c75fec84ec036d5989ff296c5138bf4c7279f1`.** [CI 51878019886](https://github.com/yaacab/booker/actions/runs/51878019886) 5/5: API 1086 PASS / 18 SKIP / 1 warning; web 72/72; critical 5 PASS + 1 reserved skip, отдельный staff recovery 1 PASS. [Smoke 51878025289](https://github.com/yaacab/booker/actions/runs/51878025289): 22 main + 2 pagination = 24/24, 0 SKIP. [PostgreSQL CI 51878020000](https://github.com/yaacab/booker/actions/runs/51878020000): PG16.16 на отдельном test-only runner Ubuntu24.04, 17 marked + 8 safety = 25/25, XML gate 0 failures/0 skip. Новый L03 тест восстанавливает фактический синтетический sealed archive с uploads в новый private Unix-socket cluster, проверяет snapshot, revision, marker, counts, constraints/indexes/uploads, неизменность источника и очистку, проверяет private monitor evidence; RPO unknown. Это закрывает синтетический CI leaf L03, но **не** реальный staging T10/O05/ARCH-04 и не включает операционное восстановление пользовательских данных.
- **D-M02:** подтверждена атрибуция текущих Manrope WOFF2 по точным побайтным хэшам и официальной OFL; [notice](design/MANROPE_LICENSE_NOTICE.md) добавлен рядом со шрифтами, новые ассеты и motion ACK отдельно.
- **Мобильные уведомления PR #83:** `7af3f6a07d63bd4809eb3d3e48db775a0f77a184` local browser RED/GREEN 1/1 на 320/390/1440, поповер появляется на мобильных ширинах и укладывается в viewport, retry/focus/Escape; physical/staging не доказаны.
- **Дизайн:** существующий Booker Figma доступен; создана отдельная [Home draft page](https://www.figma.com/design/6QGCbvU9NIW9Ba27LpDWLn?node-id=40-6) с шестью редактируемыми L/E/R кадрами 1440/390. Каноническая палитра и финальная визуальная проверка не подтверждены из-за лимита Starter, owner ACK не получен; два других draft write заблокированы до получения результата. Исторический дизайн сохранён. Это исторический срез; с 28.12.2026 Figma не является обязательным источником визуальной приёмки.

**Следующая безопасная задача:** проверка полного обновлённого локального кандидата на exact SHA и уточнение оставшихся локальных, не зависящих от внешних утверждений критериев. Не повторять уже доказанный PG CI на том же SHA и не начислять staging баллы. Внешние требования остаются открытыми. Реестр: 89/135, weighted 61/56/35. Детальный подреестр оставшихся leaf-задач: 4/126 закрыты (L01, L02, L03, D-M02), отдельно от официальных весов.

## Текущий контрольный срез · 26 декабря 2026

- **Последний полностью проверенный candidate:** draft [PR #82](https://github.com/yaacab/booker/pull/82), exact SHA `6650293130a9002a22e39aec97ef346aa84e656f`. [Standard CI 51897187912](https://github.com/yaacab/booker/actions/runs/51897187912) — 5/5 jobs; API 1121 PASS / 20 SKIP, web 79/79, critical E2E 5 PASS + 1 reserved SKIP, отдельный staff recovery 1 PASS. [PostgreSQL CI 51897187918](https://github.com/yaacab/booker/actions/runs/51897187918) — 27/27 (19 marked + 8 harness/safety, без пропусков). [Smoke 51897194164](https://github.com/yaacab/booker/actions/runs/51897194164) — 59/59, без пропусков.
- **Надёжность Studio перед beta:** `studio-create-recovery-real.spec.ts` подтверждает потерю ответа после фактического commit на тестовом API: повтор с тем же ключом возвращает созданное событие без дубликата и повторной отправки заявок. Это браузерная проверка с настоящим тестовым backend и синтетическими данными, не внешняя beta. Capability публикуется через `/health` только после проверки фактической схемы при запуске. Миграция `d24b56c78d90` в [release manifest](../infra/schema-release-manifest.v1.json) классифицирована `manual_block`: сначала согласованная миграция и проверка схемы, затем согласованные backend/frontend; смешанные версии недопустимы. Реальная миграция не выполнялась, согласование релиза не получено.
- **Более новый полностью проверенный candidate:** exact SHA `b0ade38dacea7c7b17b98991b2a05199d83535ac`, [Standard CI 51898064177](https://github.com/yaacab/booker/actions/runs/51898064177) — 5/5, API 1121 PASS / 20 SKIP, web 79/79, critical 5 PASS + 1 reserved SKIP и отдельный staff recovery 1 PASS; [PostgreSQL 51898064163](https://github.com/yaacab/booker/actions/runs/51898064163) — 27/27; [Smoke 51898059591](https://github.com/yaacab/booker/actions/runs/51898059591) — 60/60. Повторный GET карточки события после временной ошибки (`event-read-recovery.spec.ts`) восстанавливает данные существующей заявки без повторной отправки.
- **Дополнительная проверка обычной отправки:** `studio-create-success-real.spec.ts` локально 1/1 (финальный прогон 13,2 с): реальный synthetic API, одно событие с ключом, ответ `replayed: false`, две выбранные заявки артисту и площадке, неизменные идентификаторы после reload. Для добавленного теста hosted CI ожидается; это не внешняя приёмка.
- **Staging BLOCKED:** отдельный российский тестовый хост, доступ/DNS и внешняя приёмка всё ещё не подтверждены; реальный backup/restore, измерения на реальном supply, физические устройства, SMTP, платёжные и юридические ворота остаются открыты. Master по-прежнему `017f3a57ef833e353314d401fd733eea49ddd2d5`; merge, deploy, production и owner approval не подтверждены. Официальный реестр без изменений: 89/135 DONE, weighted 61% / 56% / 35%.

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
