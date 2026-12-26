# V04 / ART-07 — индекс pixel review · DRAFT · 26.12.2026

**Не принят.** Это кандидат на D-F22, рабочий подреестр D-F01–21 (не официальные ID исходного реестра). Источники: [handoff V04](V04_FIGMA_HANDOFF_2026-11-05.md), [матрица состояний](V04_KEY_PATH_STATE_MATRIX_DRAFT_2026-11-03.md), [детальный Figma progress](FIGMA_DETAIL_PROGRESS_2026-09-30.md), [ART-07 storyboard](ARTIST_VNEXT_STORYBOARD_DRAFT_2026-11-03.md), [route audit](ART07_ROUTE_AUDIT_DRAFT_2026-11-05.md), [Master Plan](../MASTER_PLAN.md). ACK от 05.11 относится к DRAFT IA, не к pixel pack и не к motion. Статусы V04/D03/V05/ART-07, баллы и релизные ворота не меняются.

Файл [Booker](https://www.figma.com/design/6QGCbvU9NIW9Ba27LpDWLn), историческая страница Detail/Motion [6:2](https://www.figma.com/design/6QGCbvU9NIW9Ba27LpDWLn?node-id=6-2). Node IDs ниже — только из зафиксированных документов; актуальный повторный визуальный просмотр не выполнен (Starter limit). **—** означает отсутствие подтверждённого dedicated node ID, не отсутствие дизайна вообще. Legacy wireframes из [FIGMA.md](FIGMA.md) не заменяют pixel frames. Все HTML — статические материалы, [индекс локальных preview](previews/index.html), не результат проверки API или устройства.

D = Default; L = Loading; E = Empty; R = Error; F = Forbidden/Signed-out; M = Reduced motion. По умолчанию каждый применимый кадр @1440/390; дополнительные ширины отдельно.

| Leaf | Семейство и локальная основа | Figma evidence (node IDs) | Что предъявить на review |
|---|---|---|---|
| D-F01 | Home — [preview](previews/home-states.html) | D: 7:2 / 8:5; M: 9:6 / 9:49; 320 reflow: 18:18; [40:6 draft page](https://www.figma.com/design/6QGCbvU9NIW9Ba27LpDWLn?node-id=40-6) — шесть L/E/R кадров 1440/390: 40:7, 40:52, 40:85, 40:126, 40:157, 40:198 (создание подтверждено 26.12, визуальное соответствие палитре не подтверждено) | Свести D/L/E/R/M, проверить palette и 390 CTA, reflow и no-JS fallback; draft page не утверждена |
| D-F02 | Поиск — [preview](previews/search-states.html) | Choice D: 11:10/13:11; L/E/R/Conflict desktop 14:12/14:69/14:126/14:183; mobile 15:15/15:57/15:99/15:141; 768 35:50; 320/200% 35:93 | Сопоставить именно V04 Search с историческим Choice; полный D/L/E/R/Conflict @1440/768/390/320, сохранение фильтров, конечный список, keyboard/contrast |
| D-F03 | Профиль артиста — [profile](previews/profile-states.html), [ART-07 #6](previews/artist-vnext-storyboards.html) | — | D/L/E/R/F, галерея, слоты, sticky CTA без перекрытий; нет обещаний доступности |
| D-F04 | Профиль площадки — [profile](previews/profile-states.html) | — | D/L/E/R/F, конкретный зал, календарь, галерея, CTA без перекрытий |
| D-F05 | Studio 1 · формат/гости — [карта шагов](V04_WIREFRAME_EVENT_STUDIO_STEPS_2_5_DRAFT_2026-11-03.md) | D: 25:19/25:95; motion storyboard 27:50 | Проверить L/E/R, фокус, preview, честный черновик; связать переходы прототипа |
| D-F06 | Studio 2 · место — [preview](previews/event-studio-states.html) | — | D/L/E/R/Conflict, дата/район/зал, выбранное место не бронь |
| D-F07 | Studio 3 · команда — [preview](previews/event-studio-states.html), [wireframe](V04_WIREFRAME_EVENT_STUDIO_STEPS_2_5_DRAFT_2026-11-03.md) | — | D/L/E/R, состав, выбор, сохранение прогресса |
| D-F08 | Studio 4 · бюджет/райдер — [preview](previews/event-studio-states.html), [wireframe](V04_WIREFRAME_EVENT_STUDIO_STEPS_2_5_DRAFT_2026-11-03.md) | — | D/L/E/R, серверная цена и неизвестные позиции, без live payment |
| D-F09 | Studio 5 · обзор — [preview](previews/event-studio-states.html), [wireframe](V04_WIREFRAME_EVENT_STUDIO_STEPS_2_5_DRAFT_2026-11-03.md) | — | D/L/E/R/Conflict, итог, редактирование, retry без двойной отправки |
| D-F10 | Control Room — [preview](previews/control-room-states.html) | — | Empty/Waiting/Error, позиция, безопасный переход к сделке, не выдавать pending за success |
| D-F11 | Deal Room — [hold/forbidden preview](previews/deal-hold-forbidden.html), [wireframe условий](V04_WIREFRAME_HOME_DEAL_STATES_DRAFT_2026-11-03.md) | Legacy only, ID — | Overview, hold active/expired, F, актуальная версия/ACK сторон, без данных чужой сделки |
| D-F12 | Кабинет заказчика — [preview](previews/cabinet-empty-error.html) | Legacy only, ID — | E/R, применимые L/F; события, пустые списки, retry, сохранение chrome |
| D-F13 | Кабинет артиста — [cabinet](previews/cabinet-empty-error.html), [ART-07 #1](previews/artist-vnext-storyboards.html) | Legacy only, ID — | Первый визит/checklist/первый слот, E/R, L/F по необходимости |
| D-F14 | Кабинет площадки — [preview](previews/cabinet-empty-error.html) | Legacy only, ID — | E/R, L/F по необходимости, заявки/календарь/услуги, права роли |
| D-F15 | Вход — [preview](previews/auth-login-recover.html) | Legacy Login only, ID — | D/R/F @390, focus, ошибки и безопасный next |
| D-F16 | Восстановление входа — [preview](previews/auth-login-recover.html) | — | D/R/F @390, код/ошибки/возврат, без обещания провайдера |
| D-F17 | Витрина артиста — [ART-07 #2](ARTIST_VNEXT_STORYBOARD_DRAFT_2026-11-03.md), [appendix](previews/artist-vnext-storyboards.html) | — | Услуги, media rights, preview, editable/readonly, ошибки |
| D-F18 | Календарь артиста — [ART-07 #3](ARTIST_VNEXT_STORYBOARD_DRAFT_2026-11-03.md), [appendix](previews/artist-vnext-storyboards.html) | — | Free/held/conflict, актуальность данных, retry и запрет ложного нуля |
| D-F19 | Входящие заявки артиста — [ART-07 #4/9/10](ARTIST_VNEXT_STORYBOARD_DRAFT_2026-11-03.md), [preview](previews/artist-vnext-storyboards.html) | — | Сумма, комиссия от API, оффер, мобильная клавиатура, retry/decline |
| D-F20 | Черновик/опубликованная карточка — [ART-07 #7](ARTIST_VNEXT_STORYBOARD_DRAFT_2026-11-03.md), [appendix](previews/artist-vnext-storyboards.html) | — | Eligibility pass/fail, причины, draft/published, граница публичного доступа |
| D-F21 | Сообщения артиста — [ART-07 #8](ARTIST_VNEXT_STORYBOARD_DRAFT_2026-11-03.md), [appendix](previews/artist-vnext-storyboards.html) | — | До/после оффера тот же контекст, retry вложений, доступы и ошибки |

## Общие условия перед D-F22

- Привязать каждое семейство к точным frame IDs (и состояниям/ширинам), проверить редактируемость, визуально сверить с DRAFT и записать расхождения. Канон V04 — cream/paper/ink/gold/mint/terra из [tokens](previews/_tokens.css); исторические тёмные detail/motion не считать проверкой новой палитры. Не перезаписывать исторические страницы.
- Проверить 1440/390, поиск также 768/320, длинные RU labels и 200% текста, контраст, Tab/focus, видимость CTA, клавиатуру, reduced transparency/no-JS fallback. Screenshot/emulation не доказывают физическое устройство; formal V07/D06/V08 отдельно.
- Локальная проверка текущих профилей (Chromium, 26.12): CTA артиста и площадки на 320×568 и 390×844 видимы, Tab/focus и hit target работают, горизонтального переполнения нет (4/4 сочетания). При прокрутке на 320/390/1440 прозрачная sticky-шапка накладывается на текст; для D-Q01 зафиксировать решение о читабельности без нарушения [NO-PLATE](../ops/UI_CHROME_NO_PLATE.md). Вариант поведения навигации требует дизайн-решения; код не менялся, физические устройства и 200% zoom не проверены.
- Motion отдельным решением [OWN-MOTION-ACK packet](../ops/OWN_MOTION_ACK_PACKET_2026-11-05.md): [конкретный v2 preview](previews/motion-slot-frame-v2.html), Tab/focus, reduced motion, no autoplay, проверки 390/1440. Сториборд 27:50 и направление 30.09 не означают ACK v2. [Права на assets](MOTION_ASSET_RIGHTS_INVENTORY_2026-12-26.md) отдельно; preview не разрешает интеграцию.
- Данные, цена, доступность, hold, актуальная версия, ошибки и роли берутся из API; никакого live payment, новых внешних публикаций или продуктового переноса. Не считать клики Figma или статический HTML E2E.

## Шаблон решения владельца (пока не заполнен)

```text
V04 PIXEL REVIEW: YES | NO | PARTIAL
Дата:
Файл / ревизия:
Принятые D-Fxx, frame ID / state / width:
Непринятые D-Fxx и необходимые изменения:
Проверка канона / читабельности / mobile:
OWN-MOTION-ACK: отдельно по packet (YES | NO, дата, комментарий)
```

До фактического ответа владельца D-F22 остаётся **OPEN**. Этот индекс фиксирует пробелы и порядок следующего review, не заполняет ACK и не закрывает V04. Возобновлять Figma-проверки только когда доступ к записи/просмотру восстановлен; не покупать план и не изменять существующие кадры ради индекса.
