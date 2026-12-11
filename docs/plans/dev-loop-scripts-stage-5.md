# План этапа 5 — Статус/уведомления (dev-loop-report.mjs)

- status: approved (2026-12-11)
- date: 2026-12-10
- role: senior-developer, specialization: backend
- master-план: `docs/plans/dev-loop-scripts-plan.md` (этап 5 в таблице §5; решения Д1–Д4, §4 «Форматтеры: полный текст уведомлений генерирует скрипт», сквозные правила §6)
- план этапа 0: `docs/plans/dev-loop-scripts-stage-0.md` (API `state-io`/`journal`/`smoke-harness` §3; kinds state|batch|micro уже существуют — batch-данные читаются без этапа 7)
- план этапа 1: `docs/plans/dev-loop-scripts-stage-1.md` (CLI-конвенции §2, коды §2.1, формат index.md §2.8, ОВ-В4)
- план этапа 2: `docs/plans/dev-loop-scripts-stage-2.md` (CLI-конвенции, spawn-прецедент §5)
- план этапа 7: `docs/plans/dev-loop-scripts-stage-7.md` (batch-домен; для этапа 5 — только форматы batch.yaml/batch-history, не вызовы)

---

## 1. Цель и границы

**Цель.** Человекочитаемые тексты — детерминированы: полный вывод `/dev-loop status`,
уведомления `LOOP <plan-id> | <status> | <EVENT>` с картой Action required и ETA,
progress-таблица, дословный `EXEC_REJECTED` — собираются одним read-only CLI из файлов
`.execution/`. Агент вызывает команду и выводит результат; суждение (что писать в
essence-строках, что решать) остаётся агенту (мастер §3 п.7: полный текст генерирует скрипт).

**Входит:**

- `scripts/dev-loop-report.mjs` — CLI: `status`, `notify`, `progress-table`, `exec-rejected`.
- `scripts/lib/render.mjs` — данные и чистые рендереры: карта событий→Action required,
  шаблоны текстов, ETA-константы, сборка markdown-блоков.
- `scripts/lib/index-io.mjs` — распаковка парсера строк `index.md` из `dev-loop-wal.mjs`
  (extract, §3.3; правка этапа 1, регресс его smoke — обязательна).
- `scripts/dev-loop-report.smoke.mjs` (+ при необходимости `lib/render.smoke.mjs`) — §7.
- Правки канонических доков (§6), атомарно с кодом.

**НЕ входит (осознанно, с якорем):**

- **Отправка/доставка уведомлений** — скрипт рендерит текст в stdout; «отправляет» его
  пользовательская сессия (агент выводит). Каналов, очередей, ретраев доставки нет.
- **Содержимое essence и решения** — что упомянуть в 1–3 строках, какой текст
  Action required в контексте, выбор момента уведомления — суждение агента; скрипт
  даёт заголовок, дефолтную строку карты и валидацию формы.
- **Интерактивные тексты планирования** — Readiness Check, вопросы уточнения,
  Approval-запрос, plan-разборы (commands/plan.md), EXEC-шаги 2–3 — не рендерятся.
- **Лайвness-вердикты** — `liveness-check` остаётся единственным источником verdict'ов
  (agent-contracts §12.4); статус рендерит факты (micro-state), не verdict'ы.
- **Мутации** — команда не пишет ни одного управляемого файла (read-only по Д3).
- **Не трогаем**: `dev-loop-fs.mjs`, `watchdog.mjs`, `utc-now.mjs`, lib-модули этапов 0–2
  (кроме extract `index-io` §3.3), dispatch.json-запись (§12 agent-contracts — вне),
  `report-check` (этап 4), batch-команды (этап 7).

**Принципы (мастер §6, этапы 1–2):** node stdlib only; идентификаторы (`--repo`,
`--plan`, `--batch`, `--event`), не пути управляемых файлов; коды выхода 0/2/3/4;
стиль `dev-loop-fs.mjs` (export-функции, ScriptError, ESM, шапка с контрактом).
Отступ от «одна JSON-строка»: **успех отдаёт渲染енный текст** (markdown/plain) — это
продукт команды; **отказ отдаёт одну JSON-строку** (`{"ok":false,"reason","detail"}`) —
контракт диагностики не меняется (§2.1, обоснование §2.6).

## 2. CLI: команды, аргументы, вход/выход, коды выхода

```text
node scripts/dev-loop-report.mjs <command> [flags]

Общие флаги: --repo <path> (cwd по умолчанию). Пути внутрь .execution/<plan>/ строятся
скриптом. Идентификаторы: assertId план (^[a-z0-9][a-z0-9-]{0,63}$), batch/item/item-id —
ITEM_RE этапа 7 (^…_-), при наличии; до этапа 7 batch-id проверяется assertId — ОВ-Я10.
```

Множественные «поля» из постановки (`notify --fields …`) разложены на типизированные
флаги — валидация на границе CLI, как в этапах 1–2 (ОВ-В4-стиль отказа на `\n`).

### 2.1 Коды выхода

Маппинг `exitCodeOf` (lib/errors.mjs): refused→2, failure→3, malformed→4.

| Код | Смысл | Типовые `reason` |
|---|---|---|
| 0 | rendered | — |
| 2 | refusal — render невозможен / вход не принят | `unknown_command`, `unknown_argument`, `missing_argument`, `bad_id`, `unknown_event` (не в EVENT_MAP, §4), `no_state` (state.yaml запрошенного плана absent — как в dev-loop-fs), `no_cycle_directory`, `missing_essence` (0 essence-строк), `bad_value` (`\n` в `--line`), `lane_ambiguous` (>1 lane-holder в index.md при resolve, ОВ-Я4), `not_lane_holder` (exec-rejected при статусе вне RUNNING/GATE/PAUSED/dev-BLOCKED), `no_active_batch` |
| 3 | failure — начатая операция прервана | `fs_error`, `spawn_failed` (fs-check не запустился/не JSON), git-spawn отказ |
| 4 | malformed — данные не по формату | причины парсера этапа 0 (`duplicate_key`, `version_unknown`, `unsupported_block_scalar`, …), `bad_line` (index.md), `bad_micro` |

Успех — **текст** (UTF-8, markdown) в stdout; отказ — **одна JSON-строка**. `--dry-run`
нет (мутирующих команд нет; read-only всегда безопасны).

### 2.2 `status` — полная сборка `/dev-loop status` (read-only)

```text
status [--plan <id>]          # без --plan — резолюция ниже
```

Без `--plan` — детерминированная резолюция subject'а (порядок фиксируется):

1. `.execution/batch.yaml` существует и парсится → batch-блок; item со статусом
   `RUNNING` (первый по file-order) и его `plan_id` → после batch-блока полный
   cycle-блок этого плана (status.md: «then the active item cycle's data»; ОВ-Я7).
2. Scan `index.md`: lane-holder = строки со статусом ∈ {RUNNING, GATE, PAUSED, BLOCKED}
   (лейн-инвариант §1a state-machine даёт максимум одну; >1 → 2 `lane_ambiguous`,
   ОВ-Я4). Ровно одна → полный cycle-блок после batch-блока (если есть).
3. Ни batch, ни lane-holder → parked-листинг (§5.4). Batch-блок при существующем
   batch.yaml идёт всегда первым (status.md).

С `--plan` — полный cycle-блок именованного цикла (batch-блок если активен — первым).

### 2.3 `notify` — полный текст уведомления

```text
notify --event <EVENT>
       [--plan <id>]               # первое поле LOOP-заголовка для cycle-событий
       [--batch <id>]              # subject batch-событий (BATCH_*/ITEM_*), ОВ-Я1
       [--status <STATUS>]         # статус заголовка; нет флага → из state.yaml --plan
       [--line <text>]...          # essence, 1..3; каждый флаг — одна строка
       [--action-required <text>]  # переопределение дефолта карты (§4)
       [--with-progress]           # добавить progress-таблицу после essence
       [--eta]                     # добавить ETA-блок (§4.2)
       [--poll-sec <n>] [--poll-cap-min <n>]   # переопределение констант ETA
```

- Секвенция: валидация event ∈ EVENT_MAP (неизвестный → 2 `unknown_event`, перечень
  допустимых в detail); batch-события требуют `--batch`, cycle-события — `--plan`
  (иначе 2 `missing_argument`); сборка текста по шаблону §5.1.
- `--status`: передан — verbatim; нет — `state.yaml --plan` → `status`; state отсутствует
  (легальные случаи: APPROVAL_REQUEST на шаге 5 exec, batch-уведомления) → 2 `no_state`
  без `--status` / рендер с переданным.
- `--with-progress`: вставляет вывод `progress-table --plan` (то же значение), если
  `--plan` задан; для batch-событий игнорируется (у batch-событий своей таблицы нет —
  ОВ-Я11: допустимость `--with-progress --plan <plan-id>` для ITEM_*).
- ETA: `--eta` добавляет блок; для событий карты ETA дефолтом не включается
  (exec.md предписывает ETA только exec-контексту — `EXEC_REJECTED` и
  «children running»-уведомления; решение: честный ETA — опция агента).

### 2.4 `progress-table` — отдельная подгенерация (orchestrator.md п.10)

```text
progress-table --plan <id> [--task <id>]...    # фильтр; без --task — все задачи state
```

- Вход: `state.yaml` (ID, status, iteration, session, `agent`) + активная сессия
  задачи: `dispatch.json` (`stem`, `session`; прецедент liveness-check в
  dev-loop-fs) → `<stem>-s<session>.state.yaml`; без dispatch.json — файл
  `<role>-r<iteration>-s<seq>.state.yaml` с максимальным mtime; нет ни того, ни
  другого — колонки `-` (DONE/PENDING-задачи естественно без файлов).
- Выход: только markdown-таблица §5.2 (без заголовков-разделов). Потребители:
  dispatch и attempt-completion (notify `--with-progress`), `/dev-loop status`.

### 2.5 `exec-rejected` — дословный шаблон (exec.md §EXEC_REJECTED)

```text
exec-rejected --plan <id> [--no-eta] [--poll-sec <n>] [--poll-cap-min <n>]
```

- Guard: статус цикла ∈ {RUNNING, GATE, PAUSED, BLOCKED} (dev-lane держатели, exec
  шаг 1); иначе 2 `not_lane_holder`.
- Выход: шаблон §5.3 дословно, `<plan-id>`, `<status>` = state.status; далее
  progress-таблица (встроена всегда); далее ETA-блок **только если есть ≥1 задача
  RUNNING с живой сессией** («when children are running» — exec.md; детекция: task
  status RUNNING ∧ micro-state `status: running`); `--no-eta` выключает и этот блок.

### 2.6 Отклонённые альтернативы

- **`status`-вывод в файл** — выбран stdout: файл = второй артефакт и путь-аргумент
  (запрещён по конвенции «идентификаторы, не пути»); агент копирует stdout.
- **JSON-выход команд рендера** (`--layout json`) — данные потребляют этапы 1–2 и lib;
  рендер существует ради текста. Опция не вводится (ОВ-Я3).
- **Spawn stage-1/2 команд для данных** (`wal check`, `dispatch-plan`) — их JSON есть
  интерфейс мутаций; статусу нужны поля, которые он читает напрямую из тех же файлов
  (единый lib-слой, без двойного парсинга и квотинг-хрупкости spawn). Оставлено только
  по-одному spawn'у: `fs-check` и `git` (§3.1).
- **`report.mjs` имя** — выбрано `dev-loop-report.mjs`: конвенция префикса CLI-скриптов
  (`dev-loop-fs.mjs`, `dev-loop-wal.mjs`, `dev-loop-op.mjs`, `dev-loop-batch.mjs`);
  слово master §5 правится при приёмке (прецедент(dispatch-commit→dispatch-apply) этапа 2 §2.7).

## 3. Источники данных и композиция

### 3.1 Сводка

| Данные | Как читается | Почему |
|---|---|---|
| `state.yaml` | `state-io.readData('state')` (этап 0) | typed-чтение — уже контракт этапа 0; spawn дал бы те же поля через распаковку чужого JSON |
| `batch.yaml`, `batch-history/*.yaml` | `readData('batch')` | kind этапа 0 существует; «зависимость от 7» сводится к форматам, не вызовам (master §5 — этап 5 зависит от 0-1-2; batch-BLOCK читается из файлов) |
| микро-state `*-rN-s*.state.yaml` | `readData('micro')` | поля current_step/last_heartbeat нужны как вербатим, verdict'ы не берутся |
| `log.md` (хвост 10) | `journal.parseLogLine` + `validateLog` (этап 0) | damaged-строки рендерятся raw; порядок строк = журнал |
| `index.md` | `lib/index-io.mjs` (extract из dev-loop-wal, §3.3) | грамматика строки принадлежит этапу 1 (§2.8 его плана); дублировать парсер = дрейф |
| `dispatch.json` / `gate/dispatch-*.json` | `JSON.parse` (нет данных → null) | та же модель, что liveness-check |
| `fs-check` | **spawn** `node <scripts>/dev-loop-fs.mjs fs-check --repo --plan` | «The script is the single source of the verdict»-прецедент (agent-contracts §12.4): граница зон — его зона ответственности, дублирование проверок недопустимо; статус рендерит результат (violations reported, never repaired) |
| git-факты (worktrees/branch) | **spawn git** `worktree list --porcelain` (+ `rev-parse --show-toplevel` для `--repo`) | тот же read-only вызов, что внутри dev-loop-fs; read-only-рендер, guards не дублируются |
| `watchdog`/`utc-now` | не вызываются | статусу не нужны свежие штампы (только файловые данные + локальное `Date.now()` для read-only сортировок; штамп-дисциплина §4 касается записи) |

Spawn-прецедент: этап 2 → `apply-state` (мутации), этап 7 → `append` (мутации).
Здесь spawn только для чужой **зоны ответственности** (fs-check) и git — оба read-only.

### 3.2 Политика частичных данных (рендер не падает целиком)

- `batch-history/<id>.yaml` не парсится → строка `(<batch-id> (unreadable: <reason>))`,
  листинг продолжается (ОВ-Я8).
- микро-файл с чужой схемой → колонки `-` + `(# malformed)` в ячейке (не отказ:
  таблица остаётся читаемой; 4 только когда нечитаем сам `state.yaml`/`index.md`
  запрошенного subject'а).
- `log.md` с damaged-строками в хвосте → raw-строка в таблице с пометкой (validateLog
  собирает дефекты; рендер — чтение, не вердикт).
- fs-check spawn вернул 2 (violations) → violations рендерятся, exit 0 (ОВ-Я6);
  spawn не стартовал/не JSON → 3.
- Нет git (не репозиторий) при `--plan`-блоке → git-раздел `(n/a: not a git repo)` и
  продолжение (fs-check отказ `not_a_repo` аналогично).

### 3.3 Extract `lib/index-io.mjs` из `dev-loop-wal.mjs`

`index`-команда этапа 1 владеет грамматикой строки (5 полей, `|`-split, `bad_line`,
ОВ-В3 «>5 полей»). Функции выносятся в `lib/index-io.mjs` (`parseIndexLine`,
`parseIndexDoc`, `formatIndexLine`), `dev-loop-wal.mjs` импортирует lib. Правка кода
этапа 1 — единственная в чужом файле; гашение: его smoke зелёный (DoD 2).
Альтернатива «импортировать `dev-loop-wal.mjs` из report» отклонена: CLI→CLI импорт
таскает argv-логику и USAGE, смешивает слои (lib — единственное легальное место).

## 4. Карта событий → Action required (данные, не код)

### 4.1 EVENT_MAP (`lib/render.mjs`, export const)

Источник каждой строки — `skills/dev-loop/commands/index.md` §Mandatory notification
events (:63–86). Таблица = данные; 20 строк дока → 23 события (составные строки
`PAUSED/RESUMED`, `ITEM_STARTED/ITEM_COMPLETED` хранятся отдельными записями).
Список закрыт навечно (ранг ОВ-7 этапа 1) — новое событие = правка дока + EVENT_MAP
одной поставкой. `subject` для валидации заголовка.

| Событие | subject | When (док verbatim) | Action required (док verbatim) |
|---|---|---|---|
| APPROVAL_REQUEST | plan | final task statement shown | yes: consent or refusal |
| APPROVAL_DENIED | plan | Approval refused, structure deleted | no |
| PLAN_READY | plan | plan shown: subtasks, dependencies, parallelization | in `/dev-loop plan`: yes — the cycle is parked; `/dev-loop exec <plan-id>` to run or leave parked. In `/dev-loop exec`: no, informational (RUNNING follows) |
| PLAN_BASE_SHIFT | plan | exec continuation: base-branch shift resolved — meta-only drift auto re-fixed, or plan verification passed and `plan_base` re-fixed | no, informational |
| TASK_STARTED | plan | a subagent starts a task: task id, role/specialization, attempt, session | no, informational |
| ATTEMPT_COMPLETE | plan | an attempt finishes: task id, role, outcome (`done|failed|blocked`), brief of what was done | no, informational |
| TASK_BLOCKED | plan | task BLOCKED: category, what to decide | yes on PLAN/EXTERNAL |
| LOOP_BLOCKED | plan | no executable tasks, list of blockers | yes |
| GATE_RESULT | plan | Gate QA and Gate Reviewer verdicts, round | yes on remarks |
| COMPLETED | plan | cycle finished: branch, task commits, gate round, base-branch finalization result | for a provider whose contract defines a planning artifact (e.g. openspec): yes — archive decision per the provider (`../providers/openspec.md`): archive the change or keep it |
| PAUSED | plan | state, active tasks | no |
| RESUMED | plan | state, active tasks | no |
| CANCELLED | plan | preserved/deleted, branches | no |
| RECOVERY_FAILED | plan | check discrepancies, decision | yes |
| BATCH_STARTED | batch | batch opened: queue size, source, strategy, failure policy | no, informational |
| ITEM_STARTED | batch | batch item cycle start: item id, plan id, result | no, informational |
| ITEM_COMPLETED | batch | batch item completion: item id, plan id, result | no, informational |
| ITEM_BLOCKED | batch | batch item BLOCKED: cause, what to decide | yes |
| BATCH_BLOCKED | batch | batch halted: systemic failure or stop policy, queue position | yes |
| BATCH_PAUSED | batch | batch state, queue position | no |
| BATCH_RESUMED | batch | batch state, queue position | no |
| BATCH_COMPLETED | batch | batch finished: per-item results (base commit / PR / blocker), totals | no |
| BATCH_CANCELLED | batch | preserved state, items, branches | no |

Политики: default `Action required` = колонка verbatim; `--action-required` заменяет
(например TASK_BLOCKED: «yes on PLAN/EXTERNAL» → конкретное «что решить»); для строк с
«no» переопределение допустимо (уточнение стиля EXEC_REJECTED «Action required: no»).
Рендер `--line`-подпорки — не задача карты: «what was done»-композиция — агент (док-правка
§6 фиксирует: essence — аргументы агента).

Сверх карты: `EXEC_REJECTED` — не событие карты; собственный шаблон exec.md §74–92,
команда §2.5.

### 4.2 ETA (формула, константы)

```text
ETA-блок (notify --eta, exec-rejected при «children running»):
  «Ближайший автоаудит — в пределах poll_interval_sec = <POLL_SEC> c от текущего тика;
   суммарное окно активной фазы ограничено max_poll_lifetime_min = <CAP_MIN> мин
   (workflows/dev-loop.md STEP_02). Тихая смерть сессии обнаруживается аудитом/watchdog:
   первый heartbeat ≤ <FIRST_SEC> c, stale > <HB_MIN> мин (budget.heartbeat_timeout_min
   из state.yaml; fallback <HB_FALLBACK> мин).»
POLL_SEC           = 75   (poll_interval_sec, workflows/dev-loop.md STEP_02.4;
                          НЕ ключ config.defaults.yaml и НЕ поле state.yaml — см. ОВ-Я2)
CAP_MIN            = 25   (max_poll_lifetime_min, STEP_02.4)
FIRST_SEC          = 300  (first heartbeat, dev-loop-fs.mjs FIRST_HEARTBEAT_SEC / §4a)
HB_MIN             = state.budget.heartbeat_timeout_min, отсутствует/null → HB_FALLBACK
HB_FALLBACK        = 7    (state-schema §4a / watchdog)
Оверрайды: --poll-sec / --poll-cap-min (тон-настройки STEP_02 — «tuning, not planning»).
```

«Честность» ETA: интервал между тиками аудита ≤ poll_interval_sec (STEP_02 pause);
ETA — верхняя граница до следующего аудита, не обещание завершения задачи. Константы
дублируются в `lib/render.mjs` как данные с указанием источников; дрифт гасится
фикстурой (§7) и ссылкой в док-правке workflows (ОВ-Я2: фикс-значения vs config-ключи).

## 5. Формат вывода (точные шаблоны)

### 5.1 `notify`

```text
LOOP <plan-id|batch-id> | <status> | <EVENT>
<--line 1>
[<--line 2>]
[<--line 3>]
Action required: <default карты | --action-required>
[--eta → пустая строка, затем ETA-блок §4.2]
[--with-progress → пустая строка, затем таблица §5.2]
```

Первое поле: `--plan` или `--batch` (ОВ-Я1: док-фикс формулировки формата под batch-id).
Заголовок строится форматтером; строки без пустых, `\n` во входе → 2. Три строки
essence — максимум (док: 1–3); ноль → 2 `missing_essence`.

### 5.2 progress-таблица (orchestrator.md :95–100, колонки дословно)

```markdown
| ID | status | iteration | session | agent | current_step | last_heartbeat |
|---|---|---|---|---|---|---|
| T1 | REVIEW | 2 | 1 | coder/backend | r1: running checks | 2026-12-10T09:58:12Z |
| T5 | PENDING | - | - | - | - | - |
```

`current_step`/`last_heartbeat` — из активной micro-state; absent → `-` (N/A-колонка).
Порядок строк — порядок `tasks[]` state.yaml (детерминизм этапа 2 §2.3).

### 5.3 `exec-rejected` (exec.md :80–87 verbatim; правка «(RUNNING)»→«(<status>)» — ОВ-Я5)

```text
LOOP <plan-id> | <status> | EXEC_REJECTED
/dev-loop exec отклонён: dev-lane занят циклом <plan-id> (<status>). Повторный exec
не создаёт второй цикл и ничего не запускает; текущий цикл уже выполняется.
Для отчёта: /dev-loop status. Результаты текущих задач придут автоматически
(следующий автоаудит — см. ETA ниже).
Action required: no

<progress-таблица §5.2>

<ETA-блок §4.2 — при «children running»>
```

### 5.4 `status` — канонический порядок секций (status.md :17–36)

```markdown
## Dev Loop status — <plan-id>
status: <status> | plan_version: <n> | gate_rounds_used: <n> | paused_from: <s|null> | updated: <iso>

### Batch                       (первый блок при активном batch.yaml, status.md :28–31)
batch <batch-id> — <status> | source: <source> | integration_strategy: <s> | on_item_failure: <p>
queue: done <n> / blocked <m> / pending <k> of <N>; next: <item-id> (pos <p>/<N>) or next: -
| id | title | status | plan_id | result |
|---|---|---|---|---|
(элементы в file-order; plan_id/result null → `-`)

### Tasks                        (только для cycle-блока; заголовок-строка выше)
<progress-таблица §5.2>

### Active agents                (пусто → «none»)
| stem | session | status | current_step | last_heartbeat |
|---|---|---|---|---|
(задачи со статусом RUNNING + micro-state status: running; при cycle-status GATE —
gate/dispatch-{qa,reviewer}.json сессии тем же образом)

### Blockers                     (пусто → «Blockers: none»)
| id | task | category | description | reported_by | since | event_id |
|---|---|---|---|---|---|---|
(blockers[] state.yaml, file-order)

### Last 10 events (log.md)      (пусто → «log.md: no events»)
| event_id | ts | subject | event | detail |
|---|---|---|---|---|
(последние 10 непустых разобранных строк; хвост damaged — raw + пометка)

### Git
working branch: exec/<plan-id> | base branch: main
worktrees: <path> @ <branch>          (git worktree list; пусто → «none»)
task branches (state): exec/T1-r2, ... (tasks[].branch, статус активен; пусто → «none»)

### fs-check
ok: no violations | violations: <join '; '> | (<reason> — spawn refusal/ошибка)
```

### 5.5 parked-листинг (нет lane-holder и нет цикла-аргумента; status.md :33–36)

```markdown
## Dev Loop status
### Batch (опционально — как §5.4, если batch.yaml существует)

### Parked PLANNED cycles (index.md; пусто → «no parked PLANNED cycles»)
| plan-id | plan_version | planning_ref | precondition_cycles |
|---|---|---|---|
(из state.yaml каждого parked-плана; поля absent → `-`)

### Completed cycles (index.md; пусто → «none»)
| plan-id | completed |
|---|---|

### Archived batches (batch-history/; пусто → «none»)
| batch-id | updated | items |
|---|---|---|
(парсинг каждого файла readData('batch'); биты → «(unreadable)»)
```

Разделы Tasks/Active agents/Blockers/Last 10/Git/fs-check в parked-режиме не выводятся
(нет subject-цикла) — фиксируется док-правкой status.md.

## 6. Правки канонических доков (атомарно с кодом)

| Файл | Раздел | Суть правки |
|---|---|---|
| `commands/index.md` | §Notification format | Полный текст уведомления (заголовок + essence + Action required, опционально ETA/progress) генерирует `dev-loop-report.mjs notify`; агент передаёт essence-строки и опции, не собирает текст вручную. Первое поле заголовка: plan-id, для BATCH_*/ITEM_* — batch-id (ОВ-Я1). |
| — | §Mandatory notification events | Примечание: таблица — данные `lib/render.mjs` EVENT_MAP; defaults «Action required» отдаются кодом; новое событие = правка таблицы + EVENT_MAP одной поставкой (список закрыт). |
| `commands/status.md` | Output | Сборка вывода — `dev-loop-report.mjs status [--plan]` (markdown в stdout; разделы и порядок = разделы этого файла, §5.4/§5.5 плана); отказы — JSON-строка с кодами 0/2/3/4; fs-check — спавн того же скрипта, violations отображаются, не исправляются. |
| `commands/exec.md` | §EXEC_REJECTED | Дословный шаблон рендерит `exec-rejected --plan <id>` (+ «(RUNNING)» → «(<status>)» и ETA-условие «при живых RUNNING-сессиях»); progress-таблица и ETA — часть вывода команды. |
| `roles/orchestrator.md` | 9 (уведомления) | TASK_STARTED/ATTEMPT_COMPLETE и lifecycle-события — через `notify` (essence — аргументы); «accompany the progress table» — `--with-progress`. |
| — | 10 (progress display) | Таблица собирается `progress-table` на каждом dispatch, attempt completion и в `/dev-loop status`; «print a markdown snapshot» — stdout команды. |
| `workflows/dev-loop.md` | STEP_01, STEP_02, STEP_06-10 (точки уведомлений) | В точках (launch → TASK_STARTED; classification → ATTEMPT_COMPLETE; STEP_06 TASK_BLOCKED; STEP_07 LOOP_BLOCKED; STEP_09 COMPLETED; STEP_10 GATE_RESULT) — `notify`; ETA-константы рендера ссылаются на значения этого документа (ОВ-Я2). |
| `docs/plans/dev-loop-scripts-plan.md` | §5, §5a | Слово «report.mjs» → «dev-loop-report.mjs» (состав этапа 5); статус этапа по приёмке. |

Не правятся: `state-schema.md` (ownership §7 не меняется — читается только),
`agent-contracts.md` (§11 read-only потребление), `state-machine.md`, `git-lifecycle.md`,
`batch-schema.md` (форматы §3–§8 читаются как есть). Master-план §5 строка «5.» при
приёмке закрывается статусом.

## 7. Smoke (`node scripts/dev-loop-report.smoke.mjs`)

Фикстуры — tmp-каталоги `smoke-harness.tmpFixture()`; реальные git-репо там, где
проверяются git/работа-деревья (прецедент `dev-loop-fs.smoke`). Детерминизм: тексты
сверяются целиком на фикстурах (шаблоны фиксированы), штампы — regex.

### 7.1 status (CLI e2e)

| # | Фикстура | Проверка |
|---|---|---|
| 1 | Полный RUNNING-цикл: задачи в статусах PENDING/READY/RUNNING/REVIEW/REWORK/INTEGRATION/DONE/BLOCKED; активные micro-state (running + current_step/last_heartbeat); DONE/PENDING — без файлов; blockers: task + loop; log.md 15 строк; 2 worktree (temp git repo) | порядок секций §5.4; колонки/N/A по §5.2; fs-check-блок «ok»; git-факты; tail = 10 строк |
| 2 | Активный batch: items PENDING/RUNNING/DONE/BLOCKED (+result, plan_id), item RUNNING → план | batch-блок первым, queue-строка, per-item таблица, затем полный блок item-цикла |
| 3 | Без циклов и батча: index.md PLANNED×2 + COMPLETED×1, batch-history/<id>.yaml | parked-таблица (plan_version/planning_ref/precondition_cycles из state.yaml parked), completed, archived; нет cycle-разделов |
| 4 | Batch активен, lane-holder'а нет | batch-блок + parked-листинг за ним |
| 5 | Отказы: state.yaml `version: 2` → 4; index.md `bad_line` → 4 (режим листинга); unknown `--plan` → 2 `no_state`; >1 lane-holder → 2 `lane_ambiguous`; fs-check violations → блок с violations, exit 0; fs-check crash → 3 | коды/reasons по §2.1 |
| 6 | Read-only: mtime/содержимое всех fixture-файлов не меняются после всех вызовов | grep-признак отсутствия записи у новых файлов |

### 7.2 notify — полный перебор карты

| # | Фикстура | Проверка |
|---|---|---|
| 7 | каждое из 23 событий §4.1 (цикл: `--plan p1 --status RUNNING --line …`; batch: `--batch b1`) | exit 0; заголовок `LOOP p1|b1 | RUNNING | <E>`; строка `Action required: <default §4.1>` байт-в-байт; essence-строки verbatim |
| 8 | переопределение: `--action-required` заменяет дефолт (TASK_BLOCKED → конкретика); batch-id без --plan; `--eta` с дефолт-константами (75/25/300/7 и heartbeat из state budget=12) | числа ETA в тексте; heartbeat fallback при отсутствии поля |
| 9 | отказы: неизвестный --event → 2 `unknown_event` (с перечнем); 0 essence-строк → 2; 4 строки → 2; `\n` в --line → 2 `bad_value`; missing --plan/--batch → 2; --with-progress у batch-события без --plan → игнор/2 (ОВ-Я11) | §2.1 |

### 7.3 exec-rejected

| # | Фикстура | Проверка |
|---|---|---|
| 10 | RUNNING-цикл с RUNNING-задачами | текст §5.3 байт-в-байт (с прогресс-таблицей и ETA); `--no-eta` снимает блок |
| 11 | RUNNING-цикл без живых RUNNING-сессий; GATE/PAUSED/BLOCKED-вариант («(PAUSED)» интерполяция, ОВ-Я5) | ETA-блок отсутствует; статус в заголовке и body |
| 12 | PLANNED-цикл | 2 `not_lane_holder` |

### 7.4 progress-table

| # | Фикстура | Проверка |
|---|---|---|
| 13 | mixed-статусы; dispatch.json (stem/session) vs fallback-newest-mtime; --task фильтр; задача без micro-файлов | §5.2 колонки; `-` для absent; порядок = tasks[] |

### 7.5 arg-surface и регресс

| # | Фикстура | Проверка |
|---|---|---|
| 14 | неизвестные команда/флаг → 2; missing; bad_id (план/batch/item); --line 4-я; одна текстовая-строка успеха / одна JSON-строка отказа | паттерн `dev-loop-fs.smoke` |
| 15 | Регресс: `lib/state-io.smoke`, `lib/journal.smoke`, `lib/batch-io.smoke` (этап 7), `dev-loop-wal.smoke` (после extract index-io — обязателен), `dev-loop-op.smoke`, `dev-loop-fs.smoke`, `watchdog.smoke`, `dev-loop-batch.smoke` (если приземлён этап 7) | все exit 0; diff `scripts/` — новые файлы + extract dev-loop-wal |

## 8. DoD

1. `node scripts/dev-loop-report.smoke.mjs` — exit 0, 0 failures; фикстуры §7.1–7.5
   перечислены в отчёте (номера §7).
2. Регресс зелёный: смоуки этапов 0–2 (+7 при наличии), `dev-loop-fs.smoke`,
   `watchdog.smoke`; `dev-loop-wal.smoke` зелёный после extract §3.3; lib-модули 0–2
   без изменений сигнатур.
3. Read-only в коде: новые файлы не содержат записи управляемых файлов (grep:
   `writeFileSync|appendLine` — только tmp-фикстуры смоука); фикс-файлы байт-в-байт.
4. EVENT_MAP 1:1 с commands/index.md §Mandatory notification events (фикстура 7); все
   23 события рендерятся; неизвестное событие — 2 `unknown_event`.
5. Тексты шаблонов §5.1–5.3 — фикстуры байт-в-байт для заголовков и EXEC_REJECTED;
   порядок секций status соответствует status.md (фикстуры 1–4).
6. Константы ETA равны значениям дока (75/25/300/7; heartbeat из state budget, fallback 7)
   — фикстуры 8; источники указаны в коде и док-правке.
7. Коды 0/2/3/4 по §2.1; успех = текст, отказ = одна JSON-строка; `--repo` единственный
   путь-аргумент; идентификаторы вместо путей.
8. node stdlib only (spawn: `dev-loop-fs.mjs`, `git`, дочерние processes смоука).
9. Док-правки §6 применены все атомарно; перекрёстная проверка: точка уведомлений
   workflows/roles/commands называет команды; grep не находит «собрать уведомление
   вручную по формату» там, где есть команда.
10. Master §5/§5a отмечены при приёмке; отчёт: фикстуры, решения ОВ §9, diff-обзор.

## 9. Риски и открытые вопросы

**Риски**

- **Р1. Дрифт карты/шаблонов док↔код** (правка дока без кода и наоборот). Гашение:
  список закрыт (ОВ-7-ранг), фикстура 7 перечитывает каждую строку, док-правки атомарны (Д4).
- **Р2. Дублирование парсера index.md** = дрейф грамматики этапа 1. Гашение: extract
  §3.3 в единственный lib; regression `dev-loop-wal.smoke` обязателен.
- **Р3. Точные тексты шаблонов — хрупкий контракт** (правка формулировки дока ломает
  фикстуру байт-сверки). Ожидаемо: правка текста — правка EVENT_MAP/шаблона одним PR.
- **Р4. Константы ETA дублируются** (док ↔ код ↔ dev-loop-fs FIRST_HEARTBEAT_SEC).
  Гашение: источники в комментарии, фикстура; ОВ-Я2 о config-ключах.
- **Р5. spawn fs-check/git внутри status** на Windows (junction, кавычки). Прецеденты:
  self-spawn utc-now (этап 1), git-спавны dev-loop-fs; spawnSync args-массивом без shell.
- **Р6. Крупные фикстуры-тексты** (многострочные ожидания) громоздки в смоуке.
  Гашение: проверки по секциям/подстрокам + полная сверка только для EXEC_REJECTED
  и заголовка notify.
- **Р7. Резолюция lane-holder по index.md** опирается на инвариант лейна; рукописные/
  легаси index-файлы с двумя активными статусами дадут `lane_ambiguous` — ожидаемый
  отказ-маршрут (агент чинит реестр/вызывает с --plan), не дефект скрипта.

**Открытые вопросы (default указан; решение — с ревью приёмкой)**

- **ОВ-Я1.** Первое поле LOOP-заголовка для BATCH_*/ITEM_*-событий: batch-id (default;
  док-фикс «plan-id|batch-id») vs отдельная строка формата `BATCH <id> | …`.
- **ОВ-Я2.** ETA-константы: код+флаги (default; значения уже в доках STEP_02/dev-loop-fs)
  vs ключи `config.defaults.yaml` (дефикс: значения стали конфигурацией, а не tuning-прозой;
  влечёт правку §3a state-schema и STEP_02).
- **ОВ-Я3.** `--layout json` для машинных потребителей статуса (default: нет; данных
  достаточно из lib/этапов 1–2).
- **ОВ-Я4.** `status` без `--plan` при >1 lane-holder: 2 `lane_ambiguous` (default)
  vs 4 (инвариант сломан = формат-дефект).
- **ОВ-Я5.** Body EXEC_REJECTED для не-RUNNING статусов: интерполяция «(<status>)»
  (default) vs отказ вне RUNNING (агент пишет вручную).
- **ОВ-Я6.** fs-check refusal/crash внутри status: рендер-строка + exit 0 (default)
  vs прокси exit-кода.
- **ОВ-Я7.** «Active item cycle's data» при батче: полный cycle-блок (default) vs
  сокращённая сводка.
- **ОВ-Я8.** Битый архивный batch-history yaml: строка `(unreadable)` (default) vs 4.
- **ОВ-Я9.** Дефолтная строка `Action required` для условных событий даётся verbatim
  («yes on PLAN/EXTERNAL»); достаточно ли как рендер, если агент не дал переопределение?
  Default: verbatim (док-вербатим), переопределение поощряется док-правкой п.9.
- **ОВ-Я10.** Грамматика batch/item id до приземления этапа 7: assertId vs ITEM_RE.
  Default: ITEM_RE унифицирован заранее в `lib/render.mjs` (одна константа; этап 7
  переиспользовать ту).
- **ОВ-Я11.** `notify --with-progress` для ITEM_* (таблица item-цикла при --plan):
  допустима (default) или ограничить cycle-событиями.
- **ОВ-Я12 (вне этапа).** Механизм синка деплой-копии `.agents` — мастер-риск 5, до приёмки.

## 10. Порядок реализации

Каждый шаг — зелёный поднабор смоука (верификация не откладывается).

1. **Каркас CLI** (`dev-loop-report.mjs`): parse/dispatch/exitCodeOf/assertId; общие
   флаги; контракт «текст на успех / JSON на отказ». Верификация: фикстура 14.
2. **`lib/render.mjs`: EVENT_MAP + notify** (заголовок/essence/Action/eta-константы).
   Верификация: фикстуры 7–9.
3. **`progress-table`**: резолюция активной сессии (dispatch.json → fallback), N/A.
   Верификация: фикстура 13.
4. **`status`, ядро cycle-блока**: state-строка, tasks, active agents, blockers, log-tail.
   Верификация: фикстуры 1, 5 (отказы чтения).
5. **`status`, batch-блок + item-цикл + queue-строка**. Верификация: фикстуры 2, 4.
6. **`status`, git + fs-check spawn + parked/completed/archived** + extract
   `lib/index-io.mjs` и регресс `dev-loop-wal.smoke`. Верификация: фикстуры 1, 3, 6.
7. **`exec-rejected`** (guard статусов, интерполяция, ETA-условие). Верификация:
   фикстуры 10–12.
8. **Полный смоук + регресс** (§7.5.15): все смоуки этапов 0–2 (+7), fs, watchdog;
   diff-осмотр (новые файлы + extract).
9. **Док-правки §6** тем же коммитом; перекрёстная проверка ссылок
   (commands/roles/workflows называют команды; EVENT_MAP ↔ док-таблица).
10. **Отчёт и передача на приёмку**: фикстуры, решения ОВ (Я1–Я11), diff-обзор,
    обновление master §5/§5a (статус + слово `dev-loop-report.mjs`).

## 11. Дополнение: опция из инцидента 2026-12-10 (R8/P7)

Метрики idle/work рассмотрены при распределении скоупа (master §9, 2026-12-11): **вне
скоупа инициатиты**, только в backlog. Кандидат при будущей приёмке надстройки — блок
«тайм-линия: работа/idle» в выводе `status` из gap-анализа `loop-log.md` (разрывы между
событиями против активных сессий). Состав этапа 5 настоящим дополнением не меняется.

## 12. Финальные решения open-questions 2026-12-11 (приоритет над §2–§11)

Источник: `docs/plans/dev-loop-scripts-open-questions.md`, решения 18, 29 и раздел
«Правки, которые эти решения вносят в планы/доки». Где §2–§11 противоречат §12 —
действует §12.

### 12.1 ETA-ключи в config

- `poll_interval_sec` (default 75) и `max_poll_lifetime_min` (default 25) — ключи
  `<repo>/dev-loop/config.yaml`, дефолты в `references/config.defaults.yaml`.
- `dev-loop-report.mjs` читает project-config (узкий yaml-map; kind `'config'`
  полностью появится в этапе 7; здесь — только эти два ключа + defaults).
- Константы 75/25 остаются fallback-дефолтами, но источник — config, не хардкод
  рендера. `state-schema` §3a дополняется описанием ключей.
- `--poll-sec`/`--poll-cap-min` — по-прежнему override.

### 12.2 ITEM_RE

- `lib/render.mjs` экспортирует `ITEM_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/`
  для batch/item id (batch-schema §1: `CH-101`); plan-id — strict lowercase
  `assertId`.
- Этап 7 переиспользует эту константу, не дублирует.

### 12.3 LOOP-заголовок batch-событий

- `LOOP <plan-id|batch-id> | <status> | <EVENT>`: для `BATCH_*`/`ITEM_*` первое
  поле — batch-id; `commands/index.md` фиксирует формулировку.
- `--batch` + `--plan` для `ITEM_*` с `--with-progress` — допустимо (ОВ-Я11).

### 12.4 Остальные решения

- `--layout json` не вводится (ОВ-Я3); успех — текст, отказ — одна JSON-строка.
- `status` без `--plan` при >1 lane-holder → 2 `lane_ambiguous` (ОВ-Я4).
- EXEC_REJECTED body — интерполяция `(<status>)` (ОВ-Я5); fs-check — строка +
  exit 0 (ОВ-Я6); полный cycle-блок в batch (ОВ-Я7); `(unreadable)` для битого
  архива (ОВ-Я8); `Action required` verbatim (ОВ-Я9).
- `stopped`/`dispatch_checked:false` — из этапа 3; `integration` stem не меняется.

### 12.5 DoD-добавление

- Smoke: ETA из config (override/defaults), `ITEM_RE` (CH-101/plan-id), LOOP
  batch-заголовок, все 23 события, status fixtures 1–6, read-only.
- `dev-loop-wal.smoke` зелёный после extract `lib/index-io.mjs`; stage 0–4 smoke
  зелёные.

## 13. Приёмка (2026-12-11)

- Статус: approved. Report smoke 102/102; регресс op 227/227, note 133/133,
  WAL 131/131, state-io 150/150, journal 106/106, report-parse 62/62, fs 68/68,
  watchdog 10/10.
- Независимое ревью: PASS после fix-раунда. Закрыты F1–F7: lane origin для
  `BLOCKED`, пустой `--status`, stale micro у DONE/BLOCKED, git spawn errors,
  независимая EVENT_MAP ↔ doc-таблица, assertion gaps, `status.md` wording.
- §12 решения применены: ETA-ключи config 75/25, `ITEM_RE`, LOOP batch-id,
  read-only status/notify, все 23 события.
- Известные MINOR/INFO follow-up: N1 (status молча теряет BLOCKED с нечитаемым
  state), N2 (newline в state.status ломает LOOP-заголовок), N3 (non-repo
  определяется по English stderr), N4 (smoke-матрицы F1–F4 неполны), плюс INFO
  по planning-lane в status. Не блокируют этап 6.
