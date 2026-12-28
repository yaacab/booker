# Приёмка текущего интерактивного BUKERGO вместо прежних макетов — DRAFT · 27.12.2026

> Исторический черновик. 28.12.2026 метод утверждён; актуальная полная матрица и решение владельца находятся в [CURRENT_BUILD_ACCEPTANCE_CROSSWALK_2026-12-28.md](CURRENT_BUILD_ACCEPTANCE_CROSSWALK_2026-12-28.md). Доказательства и незакрытые критерии сохраняются.

**Статус: предложение изменения способа доказательства, не утверждённый критерий и не отчёт DONE.** Срез исходников: draft PR #82, `018316884f5570ca0e36b40b4aed6f8e82411de8`. Последний подтверждённый полный hosted-кандидат на момент составления: `fbab1157092c075b040f194cd09d5eabd2b7c431` (1275 API + 96 web + 29 PostgreSQL + 176 browser = 1576 проверок; 22 зарезервированных/opt-in API пропуска, не выдать за выполненные). Более новый SHA ещё проходит CI; ни один из этих результатов не является staging, физической приёмкой или production.

26.12 владелец уточнил, что актуальный рабочий конструктор с его анимациями является источником визуального решения; прежние Figma/HTML-макеты не должны заменять его или служить основанием для отката. 27.12 владелец принял представленный основной M04-путь «как есть» с его текущей normal/reduced-motion хореографией и согласовал точечные правки иных показанных экранов. Это не blanket ACK непоказанных состояний, прав на медиа или всех критериев дизайна. История [V04](V04_KEY_PATH_STATE_MATRIX_DRAFT_2026-11-03.md), [индекс D-F](V04_PIXEL_REVIEW_INDEX_DRAFT_2026-12-26.md), [ART-07](ART07_ROUTE_AUDIT_DRAFT_2026-11-05.md), [старый motion packet](../ops/OWN_MOTION_ACK_PACKET_2026-11-05.md) сохраняется как справка и сравнение критериев, не как новый дизайн-канон.

## 1. Предлагаемое изменение свидетельства, не объёма

| Старый формальный критерий | Эквивалент, предлагаемый к отдельному утверждению |
|---|---|
| V04 / D-F01–21: pixel-макеты и состояния в отдельном Figma pack | Полный предъявляемый пакет действующего интерактивного кандидата: точный SHA, route/query/role/state, размеры viewport, сырые кадры + запись фактических переходов, воспроизводимый сценарий и решение владельца для конкретного семейства. Desktop/mobile и все применимые состояния сохраняются в полном объёме. |
| D-F22: полный индекс файла/узлов Figma + ACK | Индекс всех 21 семейств с постоянными ссылками на review-артефакты, точными SHA, неисправленными замечаниями, охватом и scoped ACK. Figma node ID допускается как историческая ссылка, но не заменяет доказательство текущего поведения. |
| V05 / D03 / D-W01–21 / ART-07: перенос утверждённых макетов в web | Доказательство соответствия утверждённых экранов и переходов **тому же** работающему кандидату, включая фактический API/роли и отрицательные состояния. После изменения кода проверяется соответствующая дельта на новом SHA; утверждение кадра не доказывает реализацию, а зелёный тест не заменяет визуального решения. Полные 10 storyboard ART-07 сохраняются. |
| OWN-MOTION-ACK / V06 / D05: конкретный motion из исторического preview «Рамка слота» v2 | Отдельное согласование точного motion-пакета рабочего конструктора (M04), не подмена старого ACK новым по умолчанию. Другие доступные режимы/переходы и все технические требования motion проверяются отдельно. |
| D06 / V07 / V08: доступность, адаптивность, скорость, staging | Уровни, ширины, клавиатура, WCAG AA, физические устройства, производительность, staging и внешние решения остаются без ослабления. |

В [официальном реестре](../PROJECT_PROGRESS.md) по-прежнему бинарный подсчёт: незавершённый критерий не приносит частичных баллов. Сохраняются все ID, веса, знаменатели, связи и исторические статусы: полный запуск 61/100, MVP 56/100, дизайн 35/100, 89/135 задач, 4/126 детальных leaf (L01, L02, L03, D-M02). Документ не меняет `tasks.json`, MASTER_PLAN, PROJECT_PROGRESS или статус какого-либо leaf. D-F/D-W — парные обозначения рабочего подреестра, не новые официальные задачи или дополнительные баллы.

## 2. Полнота пакета D-F01–21 / D-W01–21

D = Default; L = Loading; E = Empty; R = Error; F = Forbidden/Signed-out; M = Reduced motion; Conflict = фактическая коллизия/недоступность. Ширины по умолчанию 1440/390; у поиска исходно 1440/768/390/320; критичные маршруты и формы дополнительно 320, 768 и 200% zoom. Для несуществующего состояния — обоснование N/A по исходникам и контракту, а не выдуманный интерфейс. Ниже указаны предъявленные/согласованные части по реестру покранного review 27.12, **все строки остаются открытыми как полные D-F/D-W**.

| Парные leaf ID | Фактический маршрут / семейство | Владелец и техническое подтверждение представленной части | Остаток полного критерия |
|---|---|---|---|
| D-F01 / D-W01 | `/` Home и выбор трёх ролей | Условный ACK 01:41: сохранить BUKER, пазл, фото, крем/золото, normal motion; четыре правки (mobile chrome, reduced transition, пример календаря текущего месяца МСК, image fallback) в `home-owner-fixes.spec.ts`; hosted. | Полный D/L/E/R/M, no-JS/static fallback, 320/768/390/1440, keyboard/zoom, права/доступность реальных изображений; финальные кадры на exact SHA. |
| D-F02 / D-W02 | `/search?kind=artist`, service, venue coming-soon | Условный ACK 01:51: компактнее мобильный поиск, подписи, прозрачная шапка без перекрытий и полная активная ячейка нижней панели. `catalog-mobile-chrome.spec.ts`, пагинация и error/retry hosted. Публичная витрина площадок не открыта. | D/L/E/R/Conflict по всем веткам и ширинам, дата/фильтры/сортировка/пагинация/keyboard, 200% zoom; не выдавать общую пустоту за отсутствие результатов. |
| D-F03 / D-W03 | `/artists/[id]` | Условный ACK 02:44: сохранить композицию, кнопки «Перейти к заявке» / «Добавить в конструктор», хром/CTA; `public-profile-chrome`, `public-profile-retry`, `public-profile-cta-copy` hosted, 320/390/430/1440; физический iPhone не проверен. | Полные D/L/E/R/F, gallery/rights, слоты и действительный переход заявки (guest/signed/in/outside), keyboard/focus, error/conflict; фактические данные и final ACK. |
| D-F04 / D-W04 | `/venues/[id]` | Тот же scoped ACK 02:44; synthetic hall IDs, CTA/header/read retry проверены, public venue discovery policy не менялась. | D/L/E/R/F, один/несколько/нет залов, актуальная доступность, права фото, гостевой/рабочий переход и фактическая семантика venue/hall. |
| D-F05 / D-W05 | `/events/new`, `/assemble`: M04 формат / дата / гости | Владелец 02:33 «как есть» по представленным 12 состояниям 1440×900 normal + 390×844 reduced, сохранить текущую хореографию. Реальный synthetic API, normal и reduced доказаны локально; финал и submit recovery — hosted. | L/E/R, past/invalid/custom edges, keyboard/focus/320/768/200%, обычная анимация на мобильном и фактическое устройство; альтернативные V5/classic, если доступны, отдельный обзор. |
| D-F06 / D-W06 | Studio место / площадка / зал | Тот же M04 ACK: выбор/отложить, concrete hall preference; `studio-hall-preference.spec.ts` и synthetic success path hosted. | L/E/R/Conflict, недоступность/переизбрание, same-name halls, смена площадки и полный classic/V5 path. Предпочтение зала не обещает hard booking. |
| D-F07 / D-W07 | Studio команда / артист | Тот же M04 ACK: карусель, detail, select/defer, видимый прогресс; нормальная анимация не заменяется. Hosted штатная отправка. | L/E/R, max3/empty/retry, remove/reselect и сохранение draft, mobile sheet + desktop interaction/focus, альтернативные режимы. |
| D-F08 / D-W08 | Studio райдер / бюджет | Тот же M04 ACK: представленные ввод и бюджетные пресеты, данные synthetic. | L/E/R, пользовательские bounds/unknown/source, сохранение/ошибка, keyboard/reflow, серверная цена не вычисляется из визуального примера; no payment. |
| D-F09 / D-W09 | Studio ready / обзор / финал | Тот же M04 ACK: сохранить полный ready→finale и обе конечные CTA; `studio-m04-finale-reduced`, `studio-create-success-real`, `studio-create-recovery-real` hosted. | Полные L/E/R/Conflict, сохранение/потеря ACK/partial/version conflict/guest return как **визуальные** состояния, exact сценарии V5/classic, focus/zoom/physical. Функциональное покрытие не заменяет отдельный визуальный ACK. |
| D-F10 / D-W10 | `/events/[id]` Control Room | Q2 04:46–04:48, сохранить структуру и выделить истинный бюджет/команду/следующее действие, hold ≠ подтверждение, mobile chrome. `control-room-hierarchy.spec.ts` / own-event-facts hosted (a348). | E/Waiting/R, L/F, editor/roles/deny/retry, stale/unavailable, day/export states и связанные маршруты; никаких ложных итогов/confirmed. |
| D-F11 / D-W11 | `/deals/[id]` Deal Room | Q3 04:46–04:48, сохранить пять стадий/chat, выделить текущий этап, реальные итоги/hold/условия/version; `deal-room-clarity.spec.ts`, hold conflict, chat idempotency и reflow доказаны hosted. | Overview/active/expired/F, актуальная версия/ACK обоих, документы/вложения/chat error+retry, спор/платёжные disabled состояния, keyboard/zoom; без live OTP/денег/юридического утверждения. |
| D-F12 / D-W12 | `/cabinet/customer` | Q4 04:46–04:48, приоритет события/офферы и явные действия; пустой и заполненный dashboard проверены, hosted 857eed8-предок. | Полные E/R/L/F, partial/read recovery и роли, favorites/saved searches/messages, итоговая согласованность навигации/подстраниц. |
| D-F13 / D-W13 | `/cabinet/performer` | Q4: приоритет заявки/календарь, готовность профиля и пустые состояния; существующий checklist/черновик, scoped dashboard и cabinet-a11y hosted. ART-07 #1 частично. | Первый визит, checklist/первый слот, E/R/L/F, права и формы, все ART-07 storyboard и подстраницы. |
| D-F14 / D-W14 | `/cabinet/venue` | Q4: приоритет заявки/залы, ясные действия и профиль readiness; пустой/заполненный scoped dashboard и calendar recovery hosted. | E/R/L/F, no venue/hall/slots, viewer/writer, requests/halls/calendar/stats/publication subroutes, полный review. |
| D-F15 / D-W15 | `/login` и роли регистрации /for-artists | Старый DRAFT IA ACK и местные/hosted login/role/keyboard проверки, но **нет нового scoped screen ACK** текущих форм. | D/R/F @390, unsafe next, password/legal consent/role/validation/auth errors, 320/768/200% и screenreader; OAuth provider отдельно. |
| D-F16 / D-W16 | Восстановление входа `/login` query/state | Локальное offline staff-recovery и login browser proof; текущие recovery-экраны не предъявлены владельцу. | D/R/F @390, ошибки/истёкший токен/переход/фокус, screenreader; реальная SMTP/двойное утверждение/staging — отдельно, не обещать работающий провайдер. |
| D-F17 / D-W17 | ART-07 #2 витрина: `/cabinet/performer/services`, portfolio/settings | Общее Q4 не распространяется на эту подстраницу; старый IA, локальные формы/rights/read recovery, новая optional tariff data подготовка — не визуальная приёмка. | Услуги/media rights/preview, add/edit/delete/read-only/empty/R, актуальная работа выбранного профиля и отдельный ACK. Новые пакеты приватны; согласие на раскрытие отдельно. |
| D-F18 / D-W18 | ART-07 #3 `/cabinet/performer/calendar` | Общее Q4 не распространяется; slot error, read recovery, контраст календаря и hall ID проверены локально/hosted. | Free/held/conflict, выбранный месяц, отсутствие/неизвестно, retry, writer/viewer, реальный keyboard/accessibility/zoom и scoped ACK. |
| D-F19 / D-W19 | ART-07 #4/9/10 `/cabinet/performer/requests` | Общее Q4 не является приёмкой offer form; прежние mobile offer, archived guard, retry с сохранённой суммой и серверный quote покрыты. | Сумма/комиссия API, мобильная клавиатура, decline/retry, archive/invalid/error/deny и все состояния, отдельные кадры и ACK. |
| D-F20 / D-W20 | ART-07 #7 draft/published `/cabinet/performer` + PublicationWidget | Старый draft banner/CTA локально/CI, новая optional completeness direction Q5 не является approval публикации карточки. | Eligibility pass/fail и причины, права media, draft/published, role/visibility/false-success, CTA только к управлению; фактическая публичная проверка и scoped ACK. |
| D-F21 / D-W21 | ART-07 #8 `/cabinet/performer/messages` и deal chat | Исправление hydration, отправки idempotency и role inbox hosted; Q3 касается показанной Deal Room, не всего Messages hub. | До/после оффера тот же thread, attachment retry, чужой доступ/ошибки/empty/unread, keyboard/zoom и отдельное screen ACK. |

Дополнительные owner-пакеты (не новые семьи/баллы): PUB06 сравнение — 03:46 прокручиваемая мобильная таблица со sticky labels, 04:19 светлая стилистика, 04:32 поэтапные достоверные публичные параметры; hosted `compare-mobile`, date-real и прочие проверки. PUB07–09 share/shortlist — Q1 04:46–04:48, перестановка card/send, режимы, читабельность и честный retry; hosted `promo-share-owner` / `shared-shortlist-read`. Это отдельные утверждённые срезы в общей проверке V05/V07, не механическое добавление ещё двух D-F ID и не согласие на новые данные/доступ.

Остальные фактические маршруты из покранного реестра (briefs, FAQ, legal, admin, support, account/session controls, кабинеты и их непоказанные вкладки, demo aliases) сохраняют самостоятельный scope review. Неопубликованные/запланированные функции маркируются отдельно; никаких фиктивных экранов, реальных платежей, звонков, рассылок, новых пользователей или реальной модерации ради демонстрации.

## 3. Motion, доступность, staging: исходные требования и предлагаемый эквивалент

| Leaf | Исходное требование и предлагаемый эквивалент | Доказано / недостаёт |
|---|---|---|
| D-M01 | Формальное утверждение конкретного «Рамка слота» v2, включая keyboard/reduced. Предлагается отдельно зафиксировать фактическую M04-хореографию (overview→selections→ready→finale, normal и reduced, соответствующие scope состояния и режимы), поскольку прежний v2 не канон. | 02:33 M04 scoped ACK, не формальный ACK старого 3-step preview. После утверждения нового crosswalk нужна точная запись принятого live motion, клавиатуры, редуцированных вариантов и непринятых веток. |
| D-M02 | Права/атрибуция motion-ассетов без ослабления. | Уже DONE только для прежнего reuse-only manifest Manrope WOFF2/OFL + native CSS/JS fallback. [Инвентаризация](MOTION_ASSET_RIGHTS_INVENTORY_2026-12-26.md). Внешние фотографии/видео/новые ассеты и фактическая доставка остаются отдельными; наличие URL не даёт права. |
| D-M03 | Интеграция одобренного 3-step motion, CTA с первого кадра, API gate. Предлагается эквивалент для M04: управляющие CTA доступны/достижимы с первого релевантного кадра каждого применимого этапа; финальное действие доступно ровно при готовых фактах и не обходит API/роль/валидацию или идемпотентность. | Фактический M04 normal/reduced финал и synthetic create/recovery E2E проверены; оригинальное правило «первая сцена» не выполнено автоматически в иной хореографии. Нужно согласовать эквивалент и проверить достижимость hit/focus, keyboard и отсутствие скрытого блокирования на всех этапах. Не ускорять/обрывать понравившийся normal finale ради галочки. |
| D-M04 | Static fallback, reduced motion и reduced transparency. Сохранить все три требования, а не только один CSS media-query. | Reduced-motion финал теперь применяет конечную геометрию без WAAPI, Home reduced transition и image fallback проверены; полная no-animation/no-JS деградация, actual platform reduced transparency, все применимые ветки/навигирование не приняты. |
| D-M05 | Интегрированные keyboard/ARIA/focus, screen reader, zoom. | Выборочные Tab/landmarks/фокус и reduced browser suites hosted; недостаёт целой цепочки всех состояниях, actual screen reader (озвучивание/порядок/имена, объявления статусов), 200% zoom и проверка физического мобильного assistive workflow. |
| D-M06 | Мобильная производительность motion, реакция пользователя ≤480 ms, отсутствие layout thrash. | M04 normal step QA около 2.44–2.76s, finale headline около5.79s и CTA около7.23s, reduced headline/CTA около0.43/0.58s (synthetic viewport), владелец просит сохранить хореографию. Это суммарная длительность художественного перехода, а не latency первой реакции на input. Сохранить измеренный ≤480ms как предел согласованной интерактивной реакции/feedback, отдельно записывать total choreography; actual trace на мобильном и p95 input-to-feedback/layout/long-task нужна до признания. Если старый критерий трактует весь переход ≤480ms, уточнить его смысл явно с владельцем; не уменьшать анимацию без решения и не выдавать длинный переход за замер реакции. |
| D-Q01 | Итоговый reflow/keyboard 320/390/768/1440 и 200% zoom. | 320/390/430/1440 selected scoped suites и исторический локальный 768 evidence полезны, но full matrix текущего exact candidate + actual browser zoom 200% + keyboard path не доказаны. Не заменять 1440 @200% простым viewport 720 или CSS transform/deviceScaleFactor: фиксировать фактический browser zoom и effective CSS viewport/DPR. |
| D-Q02 | Итоговая WCAG AA: контраст, labels, focus, landmarks. | Выборочные улучшения search/profile/calendar/compare и старые Lighthouse 95/100 search@390; нужен весь критический state/route coverage, независимые keyboard и screen reader, contrast фактических цветов/media overlay, ошибки/empty/modal, focus traps/return, labels и landmark/semantic assertions. |
| D-S01 | Staging screenshot comparison с утверждённым pixel pack. | Предлагается reference pack текущего одобренного interactive SHA, а не старый Figma. Обязателен отдельный согласованный российский staging, exact deployed SHA и fixture/privacy separation, повтор desktop/mobile/browser, статусы и live motion, diff и явная приёмка. Hosted CI не staging. |

Для V07/V08 также сохраняются throttled Lighthouse/HAR, representative supply и mobile image delivery measurements, реальный физический телефон + screen-reader режимы (эмуляция Chromium без устройства — только предварительное evidence). Никаких обходов ограничений runtime, live notifications/оплат, реальных данных или production для замены доказательства. Все внешние зависимости (инфраструктура, legal/право, деньги, партнёр, SMTP/recovery, supply/pilot, AV/retention/restore) остаются прежними самостоятельными gate.

## 4. Формат одного принятого артефакта

```text
Leaf: D-Fxx / D-Wxx (или D-Mxx/D-Qxx/D-S01)
Route/query/mode:
Role / synthetic fixture identifier (без секретов):
State D/L/E/R/F/M/Conflict, N/A explanation if applicable:
Exact candidate SHA / tested merge base / env (local CI/staging/device):
Viewport CSS dimensions / device / browser / actual zoom / DPR:
Motion normal/reduced/reduced-transparency:
Screenshot IDs or review-local paths + raw motion recording (if applicable):
Keyboard / screenreader / landmarks / contrast / interaction trace evidence:
API/role boundaries and relevant automated test result:
Asset provenance/rights + placeholder disclosure:
Owner decision YES | NO | PARTIAL / date / exact scoped states and widths:
Outstanding gaps / re-review on diff:
```

Пакет хранит доказательства без сырых персональных данных, токенов доступа, приватных документов/чатов и рабочих production-данных. Формальная зелёная ячейка требует полностью выполненный пересогласованный критерий, а не число скриншотов/прогонов; новый SHA сопоставляется с принятым артефактом, затронутые сценарии перепроверяются.

## 5. Решение об эквиваленте — пока открыто

Предлагаемый порядок: (1) владелец принимает или корректирует именно этот crosswalk (не заново выбирает старый Figma или новую композицию); (2) только после этого явно обновить формальный критерий и привязки артефактов при неизменных ID/весах; (3) поэтапно показать ещё не принятые состояния действующей реализации, начиная с critical route/role failures; (4) собрать независимый a11y/mobile/asset proof и staging, после чего закрывать только целиком проверенные leaf.

```text
CURRENT-BUILD ACCEPTANCE CROSSWALK: YES | NO | PARTIAL
Дата:
Уточнения к эквиваленту (motion / Figma artifacts / review scope):
Подтверждение fixed criteria, weights and denominators:
Оставшиеся gate/решения:
```

До явного решения этот документ остаётся DRAFT. Уже согласованные основные экраны и M04 normal/reduced сохраняются; владельцу не нужно повторно подтверждать уже точно принятую часть. Новые image/mockups/Figma не заменяют работающую анимацию; не изменять исходный дизайн ради закрытия устаревшего артефакта.
