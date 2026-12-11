# План: вынос детерминированных операций Dev Loop в скрипты

- status: approved (верхнеуровневый план); детальные планы этапов — по мере старта этапов
- date: 2026-12-10
- role: senior-developer, specialization: backend
- target: `skills/dev-loop` в этом репо (канонический источник); деплой-копия `C:\Users\avver\.agents\skills\dev-loop` идентична по содержимому, обновляется после этапов (механизм синка уточнить)
- следующее действие: этап 0, подробный план — ожидает подтверждения

## 1. Контекст

Dev Loop исполняет механические операции (WAL, guards, учёт, валидация отчётов, batch-бухгалтерия)
текстом инструкций: LLM читает правила и выполняет их вручную. Задокументированные инциденты
(дрейф формата timestamp, пропущенный шаг протокола, 78 минут тишины из-за невыполняемого
механического шага) — прямые следствия. Цель: перевести детерминированные операции в код,
сохранив суждение (план, review, триаж) за LLM.

Принцип разделения — тот же, по которому построен `dev-loop-fs.mjs`:

- скриптуйте то, что (a) повторяется на каждом шаге, (b) имеет дрейф формата, доказанный
  инцидентами, (c) является safety-барьером;
- не скриптуйте суждение.

## 2. Текущее покрытие скриптами

| Скрипт | Покрывает |
|---|---|
| `scripts/dev-loop-fs.mjs` (11 команд) | root-resolve, cycle-create/remove, worktree-add/remove/recreate, branch-delete, reset-staged, fs-check, liveness-check, restart-requests |
| `scripts/utc-now.mjs` | все timestamp'ы `YYYY-MM-DDTHH:mm:ssZ` (state-schema §4) |
| `scripts/watchdog.mjs` | фоновый liveness-тикер, потребление watchdog.stop |
| `*.smoke.mjs` | регресс на фикстурах: dev-loop-fs (guard-функции), watchdog (9 фикстур) |

Граница по дизайну: dev-loop-fs намеренно не парсит общий `state.yaml` (только узкий
`parseStatePaths` для fs-check). WAL-слой обязан парсить — поэтому отдельный скрипт, а не
расширение dev-loop-fs.

## 3. Каталог детерминированных операций, оставшихся в тексте

Сводка по категориям; полная инвентаризация с построчными ссылками — в истории сессии 2026-12-10
(сканирование субагента), краткие якоря здесь.

1. **WAL / state-файлы**: композиция строки события и event_id (state-schema.md:285-345),
   7-шаговый протокол записи (:510-533), recovery-сверка и rebuild (:534-546), мутации полей
   state.yaml (счётчики, plan_version+1, blockers[], :118-178), index.md (:570-576),
   loop-log.md (:578-597), command-launch.marker (:476-505), dispatch.json
   (agent-contracts.md:429-434), SESSION_INTERRUPTED elapsed/disposition (state-schema.md:324-333).
2. **Guards + переходы**: таблицы переходов цикла/задач (state-machine.md:55-118), счётчики и
   капы (:127-173), deps PENDING→READY (workflows/dev-loop.md:64-65), слоты max_parallel +
   пересечение areas (:66-68), routing блокеров (state-machine.md:211-222), resume-target
   (resume.md:23-30), лейны (state-machine.md:39-53), Reset-триггер iteration∈{5,10} (:175-184).
3. **Session-наблюдаемость**: append progress-строки + micro-state на каждом шаге каждой сессии
   (agent-contracts.md:328-406); terminal-status guard (rule 8), future-stamp дефект (rule 6).
   Самый частый повтор цикла.
4. **Валидация отчётов**: presence/consistency обязательных полей `## Report` по контракту роли
   (agent-contracts.md:17-41), статусы/вердикты §4-§10; техническая оценка evidence остаётся LLM.
5. **Git-последовательности**: создание working branch (git-lifecycle.md:19-23), интеграционные
   precondition — staging пуст + `verdict: pass` на файле (:151-163), squash-merge + commit по
   шаблону (:164-185), planning artifacts commit §7a (:242-266), финализация по стратегиям §8
   (:268-364), meta-shift классификация (exec.md:43-61), WIP/pause/cancel проверки.
6. **Batch**: резолюция очереди (batch-schema.md:60-81), валидация (:36-37, batch.md:38),
   snapshot (:82-125), failover policy (:143-172), backlog targeted-sync (:174-187), systemic-скан
   (:151-156), архивация (:216-220).
7. **Форматтеры**: уведомления `LOOP <plan-id> \| <status> \| <EVENT>` + карта событие→Action
   required + ETA (commands/index.md:55-91), progress-таблица (orchestrator.md:95-100),
   `/dev-loop status` целиком (status.md:17-36), EXEC_REJECTED текст (exec.md:74-92).
8. **Мелочь**: watchdog.stop создание/удаление, сборка argv запуска watchdog (pause.md:22-24,
   resume.md:26-30), plan-id regex (уже есть `assertId` в dev-loop-fs.mjs, команды нет).

**Не выносим в скрипты (суждение LLM)**: содержимое отчётов, оценка качества evidence,
декомпозиция/чеклист плана пункты 2/3/4/8 (atomicity, coverage, критерии, traceability-качество),
Planner-триаж, Strategy Reset-анализ, назначение категории блокера, ранний стоп «evident looping».

## 4. Принятые решения

- **Д1**: три новых входных скрипта + `lib/`, `dev-loop-fs.mjs` не раздувать (расширяется только
  в этапе 6, где git-механика — его зона). Граница владения `state.yaml`-парсингом: только
  WAL-слой.
- **Д2**: парсер YAML-подмножества, node stdlib только, без зависимостей. Тольрантность:
  комментарии в значениях (`null  # причина`), отсутствующие поля → default, `version: 1`.
  Риск №1 — расхождение с реальными файлами; гасится smoke-фикстурами на фактические форматы.
- **Д3**: скрипты принимают идентификаторы (`--repo`, `--plan`, `--task`), не пути; зоны и
  guards как в SKILL.md §1.1. Вывод — одна JSON-строка. Коды выхода: 0 ok, 2 refusal/guard,
  3 failure, 4 malformed input (расширение ряда; 2/3 маршрутизируют как сейчас — blocker).
- **Д4**: поэтапное внедрение; каждый этап = скрипт + smoke + правка канонических доков той же
  поставкой (иначе два источника истины; политика documentation-governance).
- **Форматтеры**: полный текст уведомлений генерирует скрипт (форматы фиксированы).
- **VCS**: работа в репо (версионируется); деплой-копия `.agents` — синк после этапа.

## 5. Этапы

Порядок работ: для каждого этапа — подробный план → подтверждение → код + smoke + правка доков →
отчёт. Подтверждение одного этапа не покрывает следующий.

| Этап | Цель | Состав | Готовность (DoD) | Зависит от |
|---|---|---|---|---|
| **0. Foundation** | Инфраструктура без изменения поведения | `scripts/lib/state-io.mjs` (yaml-подмножество), `scripts/lib/journal.mjs` (parse log-строк, event_id, валидация формата), smoke-harness паттерн | Smoke green на фактических форматах state.yaml/log.md/batch.yaml; существующие скрипты не тронуты, их smoke green | — |
| **1. WAL core** | Журнал и state без рук редактирования | `dev-loop-wal.mjs`: `append`, `check`, `recover`, `apply-state`, `marker` | Append-only в коде; event_id считается; check/recover покрывают §6; smoke: обрыв мутации, дубль-id, битый state, компенсирующий ROLLBACK | 0 |
| **2. Guards + dispatch** | Таблицы переходов в коде | `dev-loop-op.mjs`: `transition`, `dispatch-plan` (read-only), `dispatch-apply`, `retry-check`, `resume-target` | Все переходы §2/§4 валидируются; запрещённые отклоняются кодом 2; smoke на таблицу переходов и slots/areas | 1 |
| **3. Session-note** | Наблюдаемость сессий одним вызовом | `dev-loop-note.mjs`: `append` (progress + micro-state, штамп utc-now), terminal-guard, future-stamp детект | Smoke: heartbeat-цикл, terminal-статус с/без отчёт-файла, future-stamp | 0; независим от 1-2 |
| **4. Report validation** | Presence/consistency полей отчётов кодом | `dev-loop-op.mjs: report-check` для ролей §4-§10 | Smoke на каждый контракт: все поля, missing, битые значения; JSON {valid, missing[]} | 0 |
| **5. Статус/уведомления** | Рендер из кода | `report.mjs: status` (сборка `/dev-loop status`), `report.mjs: notify` (шаблон + Action required + ETA) | Smoke: статус на фикстуре с батчем и без; все события карты уведомлений | 1-2, 0 |
| **6. Git-последовательности** | Интеграция/финализация через guard-скрипт | расширение `dev-loop-fs.mjs`: `branch-create`, `integration-check`, `integration-commit`, `plan-artifacts-commit`, `plan-base-classify`, `finalize <strategy>` | Smoke: squash/merge-no-ff/pr/noop, meta-shift, precondition-refusals; коды 0/2/3 сохранены | 1-2; последний по риску |
| **7. Batch** | Очередь и бухгалтерия батча | `dev-loop-batch.mjs`: resolve+validate, snapshot, item-select/cascade, backlog-sync, systemic-скан, archive-move | Smoke: три источника, каскад блокировки, systemic-детект, архивация | 1, 0 |

## 5a. Детальные планы этапов

- Этап 0 Foundation: [`dev-loop-scripts-stage-0.md`](dev-loop-scripts-stage-0.md) — accepted 2026-12-11
- Этап 1 WAL core: [`dev-loop-scripts-stage-1.md`](dev-loop-scripts-stage-1.md) — accepted 2026-12-11
- Этап 2 Guards + dispatch: [`dev-loop-scripts-stage-2.md`](dev-loop-scripts-stage-2.md) — accepted 2026-12-11
- Этап 3 Session-note: [`dev-loop-scripts-stage-3.md`](dev-loop-scripts-stage-3.md) — accepted 2026-12-11
- Этап 4 Report validation: [`dev-loop-scripts-stage-4.md`](dev-loop-scripts-stage-4.md) — accepted 2026-12-11
- Этап 5 Статус/уведомления: [`dev-loop-scripts-stage-5.md`](dev-loop-scripts-stage-5.md) — accepted 2026-12-11
- Этап 6 Git-последовательности: [`dev-loop-scripts-stage-6.md`](dev-loop-scripts-stage-6.md) — accepted 2026-12-11
- Этап 7 Batch: [`dev-loop-scripts-stage-7.md`](dev-loop-scripts-stage-7.md) — draft

Этапы 0–6 приняты (2026-12-11); этап 7 — draft, готов к ревью и приёмке. Сводка межэтапных открытых вопросов:
[`dev-loop-scripts-open-questions.md`](dev-loop-scripts-open-questions.md) — приоритеты
P0 (блокируют старт реализации) / P1 / P2.

Оборот: после завершения этапа N запускается этап N+1; статусы здесь обновляются.

Параллелизация: 3 и 4 независимы от 1-2; 7 идёт после 1 без ожидания 6.
Критический путь: 0 → 1 → 2 → 6.

## 6. Сквозные правила этапов

- node stdlib only; стиль и конвенции существующих скриптов (одна JSON-строка, идентификаторы
  вместо путей, guards с отказом).
- Каждая новая команда: smoke-фикстуры + arg-surface тест (паттерн `dev-loop-fs.smoke.mjs`).
- Правки канонических доков того же этапа атомарны с кодом: state-schema, state-machine,
  git-lifecycle, agent-contracts, commands/* — по таблице этапа.
- Правки доков не меняют требование: расхождение кода и дока — дефикс только согласованный
  (этап правит и то, и другое).
- Деплой: после приемки этапа — синк каталога skill в `.agents`.

## 7. Риски

1. Парсер YAML — новая инфраструктура; гасится smoke на фактические схемы.
2. Двойной режим при внедрении — до правки дока команда не канонична; этап атомарен.
3. Regression маршрутизации отказов — коды 2/3 должны вести к тем же blocker-маршрутам, что
   сейчас; явно в доках, правка аккуратная.
4. Расширение поверхности CLI — smoke на arg-surface обязателен.
5. Синк деплой-копии — механизм не подтверждён; уточнить до этапа 1.

## 8. Источники

- Скилл: `skills/dev-loop` (SKILL.md, workflows/, references/, commands/, roles/, scripts/).
- Скан субагента 2026-12-10: полный каталог операций с построчными ссылками (B1-B7 в истории
  сессии; сводка в §3).
- Детальные планы этапов: добавлять в этот каталог `docs/plans/dev-loop-scripts-stage-N.md`.

## 9. Дополнения скоупа из инцидента 2026-12-10

Источник: `docs/reports/incident-20261210-batch-openspec-unimplemented.md`
(батч `20261210-openspec-unimplemented`: авто-контракт нарушен поведенчески, 4 item'а BLOCKED).
Решение 2026-12-11: три позиции входят в текущий скоуп (детальная проработка — addendum-секции
§12 планов этапов), остальныe — вне скоупа скриптования. Порядок этапов не меняется.

| Рекомендация отчёта | Состояние в этом плане | Куда |
|---|---|---|
| R1: машинный инвариант автопродолжения батча + stall-watchdog | **В скоупе** — этап 7, `stage-7.md` §12.1 | `continue-check` + `dev-loop-stall.mjs` |
| R3: preflight навыков/tooling freeze | **В скоупе** — этап 7, `stage-7.md` §12.2 | манифест-freeze всех файлов навыка в batch.yaml + preflight в `item-apply --op start` + `refreeze-tools` |
| R6: tombstone пустых cycle-dir + политика веток | **В скоупе** — этап 6, `stage-6.md` §12 | `cycle-remove --allow-empty` + event `CYCLE_REMOVED_EMPTY`; политика веток — keep + машиночитаемый перечень |
| R2: failover-провайдер | Вне скоупа (выбор модели — слой harness, не скриптов цикла) | отдельная работа вне этапов |
| R4: раскладка session-файлов / дескрипторная ливность | Частично закрыто этапом 3 (пути выводятся из `--stem/--session` — ложняк-класс устранён по построению); ливность по дескриптору — вне скоупа | — |
| R5: плановый инвентарь (негативный скоуп, карта владения) | Вне скоупа (суждение планирования); кандидат — обогащение чеклиста `agent-contracts` §13 | вне этапов |
| R7: base-drift паркованных планов | Уже закрыто этапом 6 (`plan-base-check`, meta-shift) | — |
| R8: метрики idle/work | Вне скоупа (опция backlog); кандидат — надстройка этапа 5 (`status`: тайм-линия работа/idle) | опция |
| R9: целевые команды для state (без edit) | Уже закрыто этапами 1-2 by design (WAL/`apply-state`/note-CLI) | — |
| R10: evidence вне Temp, MINOR-follow-up, naming экспортов | Вне скоупа (процесс) | отдельная работа |

Инвариант приоритета: R1/R3/R6 закрываются машиной в своих этапах и не требуют немедленного
ручного хотфикса (активного батча нет). Операционное смягчение R1 до готовности этапа 7:
запуск новых батчей только с явной инструкцией автопродолжения в промпте.
