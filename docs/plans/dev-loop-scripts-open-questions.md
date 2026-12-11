# Dev Loop Scripting: открытые вопросы — финальная сводка (v3)

- status: implementation complete (2026-12-11); все 8 этапов приняты
- date: 2026-12-11
- source: планы stage-0..7 + сессии вопросов 2026-12-10/11
- реализация завершена; все 8 этапов приняты и интегрированы в main

## Решения (сессия 2026-12-10/11)

| # | Вопрос | Решение |
|---|---|---|
| 1 | Синк `.agents` | Работа только в репо; переключение деплой-копии на junction — вне скопа инициативы |
| 2 | Фикстуры | Синтетические по схемам; риск расхождения — Р1, закрывается обкаткой |
| 3 | Evidence | A: скрипт проверяет существование ссылки (`--evidence`), содержимое — `report-check` |
| 4 | Парсер | Строгий: block scalars — отказ; дубли ключей — отказ; нет `version:` — отказ; `~` нетронутого сохраняется, мутация → `null` |
| 5 | Невалидный отчёт | Блокер пользователю + поле `recovery:` (`infra_retry` с cap 2 / `user_action` c runbook) |
| 6 | Openspec CLI | По предположению (`list --json`, id+title), сверка при обкатке |
| 7 | Грамматика id | fs-id (ветки/каталоги) — strict-lowercase; item-id — шире, без точки |
| 8 | Стем Integration Agent | `integration` |
| 9 | Статус при stop | Enum `stopped` в микростейте; правило watchdog «не running = завершена» |
| 10 | Executor specialization | Удалить из Dev Loop целиком; домен — внутри сессии по role-routing |
| 11 | Origin BLOCKED | Поле `blocked_from`: атомарно в транзакции перехода, очистка при выходе, fallback-реконструкция из log, расхождение → recovery |
| 12 | Кап инфра-ретраев | `max_infra_retries` в budget, дефолт 2 |
| 13 | Блокировки | Без локов: marker + уникальность event_id + WAL-recovery |
| 14 | Нет dispatch.json | Не отказывать, `dispatch_checked:false` |
| 15 | Prose items | Advisory |
| 16 | Blocker category | Union §10 |
| 17 | Поля Gate Reviewer | verdict + Checked + Remarks; task/attempt N/A |
| 18 | Пороги цикла | `poll_interval_sec`/`max_poll_lifetime_min` — ключи dev-loop/config.yaml + config.defaults.yaml (75/25) |
| 19 | Reset `Change:` | Значение valid, если начинается с enum-токена; хвост — аннотация |
| 20 | Artifact-пути | Флаги `--artifact` (allowlist зоны) |
| 21 | Meta-пути | Только константы (.execution/, dev-loop/, openspec/) |
| 22 | Вердикт-проверка | Минимальный grep поля verdict в integration-check |
| 23 | tree_not_clean | Блокировать все записи вне `.execution/**` |
| 24 | Интеграционное ревью | Не проверять (артефакта нет); введение нормы — отдельное согласование |
| 25 | Statement openspec | Голый change-id; разворачивается выбранным адаптером источника |
| 26 | Openspec в батче | Адаптерная политика: builtin/файл — приоритет, openspec — опциональный адаптер с явным отказом |
| 27 | Backlog-комментарии | При targeted-edit снимаются (каноническая запись) |
| 28 | Дискриминатор queue-файла | Авто по первой строке + оверрайд `--format queue|selection` |
| 29 | batch_id | Авто `<YYYYMMDD>-batch<n>` + оверрайд `--batch-id` |

## Принятые дефолты пакетом

- Этап 0: ОВ-5 (числа с ведущим нулём — как есть); ОВ-1 (синтетика), ОВ-2/3/4/8 (строгий парсер — решение 4), ОВ-6/7/9 (закрыты этапом 1), ОВ-10 (синк — решение 1).
- Этап 1: В2 (legacy unknown_event/ts_non_canonical — warning), В3 (>5 полей index — первые 5 + verbatim), В4 (переносы в `--detail` — отказ).
- Этап 2: В8 (infra-retry через единый transition), В9 (база areas — RUNNING), В10 (resets[] через apply-state).
- Этап 3: Н4 (`--worktree/--branch` — инертные), Н5 (`null` без комментария), Н6 (progress-примитивы в lib).
- Этап 4: Г5 (толерантный Blocker у done/failed), Г8 (валидировать все `## Report` в integration.md), Г9 (код 4 — резерв).
- Этап 5: Я1 (batch-id в поле заголовка + док-фикс), Я3 (без --layout json), Я4 (>1 lane-holder — отказ 2), Я5 (интерполяция статуса), Я6 (fs-check внутри status — строка + exit 0), Я7 (полный cycle-блок), Я8 ((unreadable)), Я9 (verbatim-дефолты), Я11 (--with-progress для ITEM_*).
- Этап 6: Г4 (код 2 `state_malformed`), Г7 (`--detail`), Г8 (отказ при dirty checkout), Г9 (detail без evidence), Г10 (валидация plan_base 40-hex — правка этапа 1).
- Этап 7: Г7 (дозаполнение — отказ `batch_divergent`), Г8 (машинный префикс `result` не требуется), Г9 (архив навсегда неактивен).

## Правки, которые эти решения вносят в планы/доки

1. Этап 2: убрать домен-валидацию dispatch; удалить `Executor specialization` из task.md/STEP_01/чеклист §13.7/orchestrator 11; добавить `blocked_from` в state-schema §3; `max_infra_retries` в §3 budget; item-id regex (без точки).
2. Этап 3: enum `stopped` в agent-contracts §11 + парсер этапа 0 + note-CLI; стем `integration`.
3. Этап 4: `recovery:` в JSON report-check; §7 явный список полей Gate Reviewer; union §10.
4. Этап 5: ETA-ключи в config.defaults.yaml + §3a; ITEM_RE унификация; LOOP-заголовок для batch.
5. Этап 6: meta-пути только константы (без config-ключа); verdict — локальный grep; полная блокировка tree_not_clean; интеграционное ревью не проверяется (риск зафиксирован).
6. Этап 7: адаптерная архитектура источников (builtin/файл первичны; openspec — адаптер); голый change-id; авто+`--format`; авто batch_id + оверрайд; комментарии backlog снимаются.
7. Общее: деплой-копия `.agents` — вне скопа инициативы (пользователь переключит на junction сам).

## Статус

- Все 8 планов этапов: `status: approved` (2026-12-11).
- Открытых вопросов нет; follow-up MINOR/INFO зафиксированы в §приёмки
  соответствующих stage-планов.
- Реализация завершена; все 8 этапов интегрированы в main.
- Деплой-копия `.agents` — вне скопа инициативы (junction переключает пользователь).
