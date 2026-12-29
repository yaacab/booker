# Букер — схема и выпуск, 02.10.2026

Статус: **локальный аудит и репетиция на синтетических копиях**. Production DB, её `alembic_version`, точная схема, резервная копия и совместимость со старым API неизвестны. Этот документ не разрешает миграцию или deploy.

## Авторитетный срез

Обновление 02.10.2026 после recovery: Git HEAD `fbb41f5` плюс dirty diff; **43 ревизии**, single head `a03f45a67b89` после email verification `a01d23e45f67` и operator role `a02e34f56a78`. Добавлена таблица hashed recovery codes; draft manifest обновлён и остаётся `manual_block`. Адресный recovery/identity/TOTP/Alembic/schema набор 54 PASS/1 SKIP. Значения 40/ff и хеши ниже относятся к прежнему срезу и не являются текущим manifest approval.

- Git HEAD: `834fb22d71ad2d83b212a5ad5ef1e7ef9b485907`; в нём 10 ревизий Alembic с единственной вершиной `c8d9e0f1a2b3`. Текущее dirty дерево содержит 40 связанных ревизий, единственная вершина `ffbc123cd4e6` (неизменяемый снимок черновика и персональные challenges) после `feab012bc3d5`. `apps/api/booker_api/models.py`, `db.py` и Alembic имеют незакоммиченные изменения; этот срез не является production артефактом.
- `init_schema()` для SQLite вызывает `Base.metadata.create_all()` и `ensure_missing_columns()`, не ставя `alembic_version`; для PostgreSQL вызывает Alembic `upgrade head`. Поэтому SQLite с похожими таблицами и без version row считается **unversioned/unknown**, а не ревизией `c8d9e0f1a2b3`. Для установленного production возможны более ранние Alembic ревизии, текущая c8, неверсированная SQLite схема или иное состояние. Без чтения реальной DB выбор одной из них невозможен.
- Новые миграции включают преобразование платежей в obligations и ledger, support, attribution, SLA, публикацию, сообщения, rate limit и журнал исправлений внешнего расчёта. Статический анализ `upgrade()` помечает SQL, изменяющий данные, условный DDL, drop/rename/type/not-null без безопасного default и неизвестные вызовы `manual_block`. Даже `create_table`, nullable `add_column` и index требуют проверенного манифеста. `downgrade` не является доказательством обратимости данных.

## Локальные артефакты и gate

`infra/schema-release-manifest.v1.json` — **draft**, а не разрешение. Он фиксирует порядок ID, путь и SHA-256 каждого файла, исходную ревизию c8, целевую вершину `ffbc123cd4e6` и классификацию; поля владельца, хеша репетиции и data backup пусты. Текущий SHA-256 черновика: `5da4f3ec9130e1f46ba36465cd632502e8879275ebd128e6c9f3513f255bd965`; SHA-256 ревизии ff: `e6139300398082fee80ba97b2ee9dea81c67702c1c48cdd7e5468ed7f57283fd`. `infra/schema_release.py` проверяет одну цепочку без разрывов/ветвлений, точные хеши, известную исходную ревизию и внешний exact hash утверждённого манифеста. Текущий черновик закономерно отклоняется из-за `manual_block` после c8. Обхода классификатора путём заполнения полей нет.

`infra/release_deploy.py` при изменении DB/model/migrations требует защищённые `BOOKER_SCHEMA_*` значения, точный манифест, отдельное evidence предварительной миграции, совпадение source revision, backup/rehearsal hashes и фактическую target revision **активной SQLite**. PostgreSQL URL блокируется явно: устаревший SQLite-файл не может служить доказательством рабочей PG. Отсутствие evidence, неизвестная schema и текущий `manual_block` закрывают выпуск. Он **не запускает** миграции сам: это отдельная pre-switch фаза с проверенной копией, backup v2, планом остановки записи/совместимости и владельцем. После миграции откат кода не откатывает DB; при несовместимости нужен отдельный data restore plan.

## Репетиция и предел доказательства

`apps/api/tests/test_schema_release.py` проверяет единственную цепочку, разрыв/две вершины, tamper манифеста/файла, неизвестную неверсированную SQLite, корректный synthetic exact baseline и опасные операции. Локальная SQLite копия с c8 обновлена до fd дважды без изменения исходного файла, с integrity/FK и сохранением записи поддержки. Вторая репетиция использовала реальный sealed backup и restore evidence v2, после чего обновляла **восстановленную копию**. Репетиция сверяет её hash/size с bound manifest архива, отвергает SQLite WAL/SHM/journal рядом с source и сохраняет critical ID/count/stable-value fingerprints, включая статус платежа. Тестовые booking, offer, payment и support сохранили связи; total/advance, payment amount и ledger capture проверены адресно. Подмена источника с той же ревизией, изменение payment status и отказ миграции блокируются, восстановленный исходник остаётся неизменным. `test_alembic.py` отдельно покрывает часть платежных backfill, в том числе external status и ledger. Это не исчерпывает все сочетания offer/payment/support и не доказывает production data safety.

PostgreSQL тест запускается только при `TEST_POSTGRES_DSN` в изолированной временной схеме с loopback/test-name guard. При отсутствии DSN результат **SKIP, не проверено**. После добавления fd адресные data-subject/schema/Alembic/saved-search tests: **38 PASS, 2 SKIP**; opt-in PostgreSQL миграция и schema integration не выполнялись без DSN. Никаких операций с реальной production DB, SSH или staging не выполнялось.

После добавления `feab012bc3d5` отдельный legal/schema срез дал **29 PASS, 1 SKIP**, полный API suite — **615 PASS, 8 SKIP**. Следующий P0-B срез добавил `ffbc123cd4e6`; расширенный P0-B API/schema/Alembic/config набор дал **120 PASS, 6 SKIP**, финальный race-срез после Event lock — **51 PASS, 5 SKIP**, полный API — **628 PASS, 9 SKIP**. Он включает adoption runtime SQLite, SQLite FK-equivalent triggers и собранные opt-in PostgreSQL гонки выпуска/состава и подтверждений двух сторон; без `TEST_POSTGRES_DSN` PostgreSQL остаётся SKIP. Последующий S06 срез добавил `a01d23e45f67` для email proof: manifest теперь содержит **41** связанную ревизию, schema/Alembic/email **37 PASS, 1 SKIP**, полный локальный API **711 PASS, 9 SKIP**. Весь выпуск остаётся `manual_block`; PostgreSQL runtime и production migration proof не получены.

## Следующий контрольный шаг

1. В отдельном разрешённом read-only окне определить фактический engine, точный `alembic_version` (включая отсутствие/несколько строк), schema fingerprint, сохранность критических строк и реальный deployed code SHA; записать без секретов. Никаких stamp по сходству таблиц.
2. Для каждой обнаруженной исходной версии и неверсированной legacy-схемы подготовить отдельную репетицию на подтверждённой копии. Разобрать каждый `manual_block`, финансовые значения и необратимость. Добавить PostgreSQL в отдельной test schema.
3. Владелец данных утверждает точный манифест, совместимость old/new API, окно записи, sealed backup/restore v2, RTO/RPO и план остановки/отката. Evidence связывает observed before, архив, репетицию и target. Только после этого возможна отдельная миграционная фаза и затем release switch.

## Дополнение: отдельная роль поддержки

После исторических срезов выше добавлена ревизия `a02e34f56a78` от `a01d23e45f67`. Текущая dirty-цепочка содержит **42** ревизии с единственной вершиной `a02e34f56a78`; draft manifest с `manual_block` совпадает с точным Alembic inventory. Ревизия добавляет `users.is_support_operator=false` и guard подтверждённого email для назначения роли. Адресные role/queue/schema/Alembic тесты **31 PASS, 1 SKIP**; финальный полный API suite после роли и ACL **716 PASS, 9 SKIP**. PostgreSQL в этом срезе не запускался. Production schema и разрешение на выпуск по-прежнему отсутствуют.

### L01 · создание события с повторной отправкой

Черновик Alembic `d24b56c78d90` следует за `c13a45b67c89` (54-я ревизия).
Перед обновлением проверить схему таблицы `events` и время блокировки при создании
уникального индекса `uq_events_org_create_key (organization_id, create_key_hash)`.
Две новые колонки VARCHAR(64) допускают NULL. У прежних событий оба значения NULL.
Для выпуска нужны ручная проверка черновика manifest, резервная копия и репетиция
на отдельном staging. При откате приложения сохранить обе колонки и индекс.

Для POST /events ключ Idempotency-Key длиной 8–128 символов относится к автору,
организации и операции создания. Для одной попытки клиент повторяет ключ и исходные
данные. Сервер хранит хеш ключа и отдельный отпечаток полей создания с учётом
значений по умолчанию и состава события. Первая запись возвращает replayed=false,
повтор после проверки права записи возвращает текущие id, status, requirements и
replayed=true. Изменение данных с тем же ключом даёт 409. Без заголовка каждый
запрос создаёт новое событие и возвращает прежние три поля ответа.
