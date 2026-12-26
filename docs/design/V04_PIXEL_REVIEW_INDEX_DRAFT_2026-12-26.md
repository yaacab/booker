# V04 / ART-07 — индекс pixel review · DRAFT · 26.12.2026

**Не принят.** Это кандидат на D-F22, рабочий подреестр D-F01–21 (не официальные ID исходного реестра). Исторический контекст: [handoff V04](V04_FIGMA_HANDOFF_2026-11-05.md), [матрица состояний](V04_KEY_PATH_STATE_MATRIX_DRAFT_2026-11-03.md), [детальный Figma progress](FIGMA_DETAIL_PROGRESS_2026-09-30.md), [ART-07 storyboard](ARTIST_VNEXT_STORYBOARD_DRAFT_2026-11-03.md), [route audit](ART07_ROUTE_AUDIT_DRAFT_2026-11-05.md), [Master Plan](../MASTER_PLAN.md). ACK от 05.11 относится к DRAFT IA, не к pixel pack и не к motion. Статусы V04/D03/V05/ART-07, баллы и релизные ворота не меняются.

Файл [Booker](https://www.figma.com/design/6QGCbvU9NIW9Ba27LpDWLn), историческая страница Detail/Motion [6:2](https://www.figma.com/design/6QGCbvU9NIW9Ba27LpDWLn?node-id=6-2). Node IDs ниже — только из зафиксированных документов; актуальный повторный визуальный просмотр не выполнен (Starter limit). **—** означает отсутствие подтверждённого dedicated node ID, не отсутствие дизайна вообще. Legacy wireframes из [FIGMA.md](FIGMA.md) не заменяют pixel frames. Все HTML — статические материалы, [индекс локальных preview](previews/index.html), не результат проверки API или устройства. **Решение владельца 26.12:** старый Figma/HTML draft не является нормативным дизайном рабочей реализации, особенно Studio с уже добавленными анимациями. Источник текущего визуального review — фактический работающий кандидат PR #82, SHA `f48ff61f93fe0763b22a7829a095ff63c1fc248b`; исторические кадры сохраняются только как справка, не как основание откатывать дизайн.

D = Default; L = Loading; E = Empty; R = Error; F = Forbidden/Signed-out; M = Reduced motion. По умолчанию каждый применимый кадр @1440/390; дополнительные ширины отдельно.

| Leaf | Семейство и локальная основа | Figma evidence (node IDs) | Что предъявить на review |
|---|---|---|---|
| D-F01 | Home — [preview](previews/home-states.html) | D: 7:2 / 8:5; M: 9:6 / 9:49; 320 reflow: 18:18; [40:6 draft page](https://www.figma.com/design/6QGCbvU9NIW9Ba27LpDWLn?node-id=40-6) — шесть L/E/R кадров 1440/390: 40:7, 40:52, 40:85, 40:126, 40:157, 40:198 (создание подтверждено 26.12, визуальное соответствие палитре не подтверждено) | Свести D/L/E/R/M, проверить palette и 390 CTA, reflow и no-JS fallback; draft page не утверждена |
| D-F02 | Поиск — [preview](previews/search-states.html) | Choice D: 11:10/13:11; L/E/R/Conflict desktop 14:12/14:69/14:126/14:183; mobile 15:15/15:57/15:99/15:141; 768 35:50; 320/200% 35:93 | Сопоставить именно V04 Search с историческим Choice; полный D/L/E/R/Conflict @1440/768/390/320, сохранение фильтров, конечный список, keyboard/contrast |
| D-F03 | Профиль артиста — [profile](previews/profile-states.html), [ART-07 #6](previews/artist-vnext-storyboards.html) | — | D/L/E/R/F, галерея, слоты, sticky CTA без перекрытий; нет обещаний доступности |
| D-F04 | Профиль площадки — [profile](previews/profile-states.html) | — | D/L/E/R/F, конкретный зал, календарь, галерея, CTA без перекрытий |
| D-F05 | Studio · формат / дата / гости — фактический `/events/new` (M04 default), V5 `/events/new?m04=0` | История: D 25:19/25:95; 27:50 (не канон) | Review текущих шагов выбора формата, даты и гостей, переходов и фокуса; D @1440/390, M @390; L/E/R и дополнительные состояния отдельно |
| D-F06 | Studio · площадка — те же рабочие маршруты | [Исторический preview](previews/event-studio-states.html) | Review выбора/отложенной площадки: проверен deferred venue, не бронь; D/M @1440/390, L/E/R/Conflict и конкретный зал отдельно |
| D-F07 | Studio · команда / DJ Nova — те же рабочие маршруты | [Исторический preview](previews/event-studio-states.html) | Review карточки → detail → select (M04 mobile sheet / desktop grow), состав и сохранение прогресса; D/M @1440/390; L/E/R отдельно |
| D-F08 | Studio · райдер / бюджет — те же рабочие маршруты | [Исторический wireframe](V04_WIREFRAME_EVENT_STUDIO_STEPS_2_5_DRAFT_2026-11-03.md) | Review райдера и бюджета в реальной сборке; D/M @1440/390; неизвестные позиции, L/E/R и серверная цена отдельно, без live payment |
| D-F09 | Studio · ready / обзор — те же рабочие маршруты | [Исторический preview](previews/event-studio-states.html) | Review видимой и достижимой CTA в ready, V5 format → overview; D/M @1440/390; финал/отправка, L/E/R/Conflict и retry требуют отдельной проверки; предыдущие функциональные тесты не заменяют visual ACK |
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

## Свидетельства фактического Studio · 26.12, 22:32–22:34 МСК

На exact SHA выше локальный Chromium с synthetic API; режимы 1440 normal / 390 normal / 390 reduced. Путь сборки M04 default прошёл 7/7 этапов: формат, дата, гости, DJ Nova detail/select, отложенная площадка, райдер, бюджет → ready; CTA доступна и hit target подтверждён, горизонтального переполнения документа нет. В reduced @390 внутренний список имел scrollLeft=33, но все семь меток и CTA видимы, без обрезания; фиксируем наблюдение, не подтверждённый блокер. V5 при `?m04=0` проверен отдельно на переходе format → overview.

- M04 normal: CSS transform карточки 440 мс / opacity 300 мс, bob 8 с / ring 600 мс, mobile sheet и desktop grow 580 мс; реальные WAAPI 220 + 780 мс. Reduced: 0 running animations, CSS .01 мс, без движения.
- V5 normal: jrRise 620 мс / jrOut 380 мс / jrIn 420 мс, движение наблюдалось; reduced fade 240/200 мс без движения. Сохранить эти рабочие переходы для review, а не заменять статическим Figma.
- Локальные артефакты на Mosru (не опубликованы): `/tmp/booker-studio-motion-dec26.jDuk8N/m04-contact.png`, `v5-stable-contact.png`, логи `run.ooBFgQ/run.log`, `run.7RvhTA/run.log`, `run.7UPuJQ/run.log` в том же каталоге. Review владельца: открыть текущую реализацию/контактные листы, пройти последовательность обоих вариантов на указанных ширинах и зафиксировать конкретный state/width/SHA и решение; статический кадр не является доказательством движения.

В первичном аудите не проверялись finale/отправка. Дополнительная локальная проверка M04 на 390×844, normal/reduced, выявила обрезанный финальный кадр при reduced; исправление `7b45dbb51413f5641d76009caee243079ef364e3` сохраняет прежний normal WAAPI (1300/1100/1150/1150/1150 мс), reduced сразу применяет те же конечные геометрические параметры без WAAPI. Synthetic real API: в обоих режимах Event POST200 и одна заявка POST200; обе CTA видимы/hit, переход в собственное событие. RED→GREEN 1/1, одинаковый конечный прямоугольник [-304.98, -16.88, 694.98, 860.87], ширина документа 390; локальные артефакты `/tmp/booker-m04-finale-fix-dec26.9zAPBZ` (`run.TmKdaq/run.log`, `run.R5ZM33/run.log`, `green-contact.png`), remote images replaced with synthetic SVG, внешние assets/права не проверялись. Это новый локальный факт, не формальный ACK. Физические устройства, все L/E/R/Conflict-состояния и окончательная приёмка motion отдельно; предыдущие функциональные тесты зафиксированы отдельно в Master Plan.

## Общие условия перед D-F22

- Для D-F05–09 и D-F22 предъявлять фактические маршрут/режим/state/width и exact SHA, контактные листы и живое движение; замечания владельца фиксировать относительно текущего работающего кандидата. Для прочих семейств исторические frame IDs, редактируемость и [tokens](previews/_tokens.css) служат справкой, не доказательством принятой палитры или каноном для замены текущего web. Не перезаписывать исторические страницы.
- Проверить 1440/390, поиск также 768/320, длинные RU labels и 200% текста, контраст, Tab/focus, видимость CTA, клавиатуру, reduced transparency/no-JS fallback. Screenshot/emulation не доказывают физическое устройство; formal V07/D06/V08 отдельно.
- Локальная проверка текущих профилей (Chromium, 26.12): CTA артиста и площадки на 320×568 и 390×844 видимы, Tab/focus и hit target работают, горизонтального переполнения нет (4/4 сочетания). При прокрутке на 320/390/1440 прозрачная sticky-шапка накладывается на текст; для D-Q01 зафиксировать решение о читабельности без нарушения [NO-PLATE](../ops/UI_CHROME_NO_PLATE.md). Вариант поведения навигации требует дизайн-решения; код не менялся, физические устройства и 200% zoom не проверены.
- Motion фактической Studio показывать по свидетельствам выше. Формальный [OWN-MOTION-ACK packet](../ops/OWN_MOTION_ACK_PACKET_2026-11-05.md): [конкретный v2 preview](previews/motion-slot-frame-v2.html), Tab/focus, reduced motion, no autoplay, проверки 390/1440. Сториборд 27:50 и направление 30.09 не означают ACK v2. [Права на assets](MOTION_ASSET_RIGHTS_INVENTORY_2026-12-26.md) отдельно; preview не разрешает интеграцию.
- Данные, цена, доступность, hold, актуальная версия, ошибки и роли берутся из API; никакого live payment, новых внешних публикаций или продуктового переноса. Не считать клики Figma или статический HTML E2E.

## Шаблон решения владельца (пока не заполнен)

```text
V04 PIXEL REVIEW: YES | NO | PARTIAL
Дата:
Рабочий candidate / SHA:
Принятые D-Fxx, маршрут / режим / state / width / SHA (frame ID только если уместен):
Непринятые D-Fxx и необходимые изменения:
Читабельность / mobile / фактические анимации (normal/reduced):
OWN-MOTION-ACK: отдельно по packet (YES | NO, дата, комментарий)
```

До фактического ответа владельца D-F22 остаётся **OPEN**. Этот индекс фиксирует пробелы и порядок следующего review, не заполняет ACK и не закрывает V04. Следующий review — рабочий кандидат, не повтор Figma-проверок; не покупать план и не изменять существующие кадры ради индекса.

## H01–H02 — условное решение владельца · 27.12.2026

Владелец согласовал главную и выбор роли с четырьмя точечными изменениями: мобильная навигация без перекрытия текста, мгновенный переход в reduced motion при сохранении обычной анимации, календарь с текущим месяцем по Москве (пример, не сведения о доступности), корректная обработка недоступных фотографий. Visual ACK условный, не итоговый D-F01/D-F22. Локальная синтетическая проверка коммита `f60c7397cf945dfc53816b6c34ccf089934b4946`: RED→GREEN 1/1, 1440×900 normal / 390×844 normal и reduced; 79/79 web unit, TypeScript. Видимые сломанные изображения 11→0, SVG satellites 6→0 при отказе, 146 успешных синтетических HTML images сохранены при загрузке; 12 частей и исходные URL сохранены. Москва 01.02.2028 (UTC 31.01), 29 дней, выделен 1; normal transition сохраняется, reduced сразу reg. При мобильном scrollTop84 nav не накрывает заголовок, /legal hit. Контрольные кадры с заглушками и фиксированной тестовой датой; внешние права/фотографии и физический телефон отдельно. Согласование текущих экранов продолжается; не применять архив Figma как канон.

## PUB01–03 — условное решение владельца · 27.12.2026

Сохранить каталог и поиск, карточки/условия, закрытую публичную витрину площадок до подключения реальных владельцев. Владелец согласовал три корректировки (прозрачная шапка без перекрытия текста, компактный мобильный поиск, читабельность статусов) и дополнительно полный фон активной ячейки мобильной навигации. Локальная проверка `b2f02e84f5cc1729cee3f947f2d833fb535521a4` + `9280742266ac11161f2885a44f9d2afd5b6060c9`: RED→GREEN 6/6 и 6/6 на реальном isolated demo API, 320/390, первые карточки раньше, подписи 12 px, прозрачная шапка уходит при прокрутке, активные Каталог/Сделки/Профиль заполняют ячейку (±1.5 px), без горизонтального переполнения, проверены авторизованные сделки/профиль и маршрутная классификация. Главная сохраняет собственную композицию с скрытой общей навигацией. Физическое устройство, полный pixel-review, прочие состояния и права медиа отдельно; не закрывает V04/D-F22.

В фактическом просмотре Control/Deal Room обнаружены неверные отсутствующие данные события, отправка сообщения HTTP400 и ложный текст просрочки при ранних фазах. Локальные исправления `c369aa1049b409857aef19a063cba810661fa110`, `7ca6ea13b83af1b4de66283ca47461baf5fa5945`, `2251b532531de145cca156300c7b60cc630afc61` проверены на изолированных синтетических данных. Текущая сумма актуального предложения с комиссией, бюджет и заметки показываются без выдуманных данных; неоднозначный повтор доставки не дублирует сообщение, текст следующего шага зависит от уже существующего действия и реального состояния платежа (никаких реальных платежей/отправок и изменения прав). Формальный дизайн ACK Control/Deal Room остаётся открытым.
