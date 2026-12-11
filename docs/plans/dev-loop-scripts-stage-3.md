# План этапа 3 — Session-note (dev-loop-note.mjs)

- status: approved (2026-12-11)
- date: 2026-12-10
- role: senior-developer, specialization: backend
- master-план: `docs/plans/dev-loop-scripts-plan.md` (этап 3 в таблице §5 «Session-note»; каталог операций §3 п.3 и п.8 «мелочь»; решения Д1–Д4; сквозные правила §6)
- план этапа 0: `docs/plans/dev-loop-scripts-stage-0.md` (API lib §3: `state-io` micro-дескриптор, `journal.appendLine`, `errors`, `smoke-harness`; формат progress-строки — резервация под этап 3, §1)
- план этапа 1: `docs/plans/dev-loop-scripts-stage-1.md` — пересечений по форматам журналов нет: этап 3 не пишет `log.md`/`loop-log.md`/`state.yaml`; пересечение только по timestamp-политике (§3.5, повторена из §5.3 этапа 1)
- ядро контракта: `skills/dev-loop/references/agent-contracts.md` §11 (правила 1–10)

---

## 1. Цель и границы

**Цель.** Один вызов CLI заменяет ручное ведение пары observability-файлов сессии
(`<stem>-s<seq>.progress.md` + `<stem>-s<seq>.state.yaml`) на каждом шаге каждой сессии —
самый частый повтор цикла (master §3 п.3). Штампы, heartbeat-семантика, терминальный guard
(rule 8) и future-stamp-детект уходят в код; суждение (содержимое шагов, отчётов, статусная
семантика) остаётся LLM.

**Входит:**

- `scripts/dev-loop-note.mjs` (~350–400 строк) — CLI: `append` (progress-строка +
  micro-state одним вызовом, штамп из `utc-now.mjs`, терминальный guard, future-stamp
  флаги), `stop-file` (watchdog.stop), `watchdog-argv` (сборка строки запуска watchdog).
- Расширение `lib/journal.mjs` (~60 строк): `formatProgressLine` / `parseProgressLine` —
  по резервации §1 этапа 0 («формат `*-s<seq>.progress.md` добавляется этапом 3, отдельные
  функции, без ломки существующих»). Единственная правка lib; остальная lib не меняется.
- `scripts/dev-loop-note.smoke.mjs`.
- Правки канонических доков (§5), атомарно с кодом (Д4).

**Решения по составу (master §3 п.8, запрошенные «реши сам»):**

| Вопрос | Решение |
|---|---|
| `heartbeat` alias | Не вводится: каждый `append` уже обновляет `last_heartbeat`; отдельная команда не добавляет семантики, лишь размывает arg-surface. Док-правка: «heartbeat — это append» (§5) |
| terminal-guard: в той же операции или отдельной проверкой? | В той же операции (`append --status done|failed|blocked`): guard «отчёт-файл существует» проверяется в момент вызова, до любой записи; отказ 2 `report_missing` не изменяет файлы. Обоснование: отдельная проверка добавила бы гонку «проверил → отчёт удалили/не записал → записал статус» и лишний вызов; same-operation guard замыкает rule 8 детерминированно |
| `watchdog-argv` | Входит в этап, размещён в `dev-loop-note.mjs`: stop-file + argv — один кластер «watchdog-мелочь». Этапу 5 не место (не уведомление пользователя); `dev-loop-fs.mjs` до этапа 6 не расширяется (Д1) |
| Инвариант «сессия пишет только свои файлы» | Три guard-слоя: (1) пути файлов выводятся из проверенных `--stem/--session` + зоны, никаких произвольных путей; (2) кросс-чек по диспетч-контексту `foreign_session` (§3.4); (3) `session_closed` — отказ писать в micro-state с терминальным статусом (§3.4) |

**НЕ входит (якоря):**

- WAL/`state.yaml` — этап 1. Note никогда не пишет и не бампит `state.yaml`.
  `watchdog-argv` читает `budget.heartbeat_timeout_min` узким regex (прецеденты
  `watchdog.mjs:heartbeatTimeoutFromState`, `dev-loop-fs.mjs:parseStatePaths`), полный
  парсер либа для state.yaml не тянет — граница владения Д1 сохраняется.
- `dispatch.json` — зона Orchestrator (этап 1/2 `dispatch-*`). Note только читает файл для
  кросс-чека (§3.4) и не отказывает при его отсутствии.
- liveness-аудит (`liveness-check`, watchdog) — уже скриптованы; не трогаются, note их
  потребители (mtime обоих файлов двигается каждым вызовом).
- Содержимое отчетов `<stem>.md` / `integration.md` / `plan.md` — LLM; скрипт проверяет
  только факт существования (rule 8).
- Считать/валифицировать `seq` из `state.yaml` — нет: активная seq приходит аргументом
  (передаётся Orchestrator'ом при запуске, state-schema §1); связь с диспетч-контекстом —
  через кросс-чек, не через полный парсинг state.yaml.
- Замена `utc-now.mjs` — не изменяется, вызывается спавном (§3.5).
- `lib/state-io.mjs`, `lib/errors.mjs`, `lib/smoke-harness.mjs`, `dev-loop-fs.mjs`,
  `watchdog.mjs` — потребление / не трогаются.

**Зависимость:** этап 0 принят (lib на месте). От этапов 1–2 не зависит: сессии не пишут
WAL (state-schema §7), параллелизация как в master §5a.

**Принципы (мастер §6):** node stdlib only; одна JSON-строка на stdout во всех случаях;
коды выхода 0/2/3/4 (Д3); стиль `dev-loop-fs.mjs` (export-функции, ScriptError-иерархия
этапа 0 вместо Refused-only, `isEntryPoint`, шапка-комментарий со ссылками на доки);
идентификаторы, не пути — единственное исключение `execution_dir` (§4).

## 2. CLI `dev-loop-note.mjs`

### 2.1 Адресация и общий каркас

```text
node dev-loop-note.mjs <command> [flags]

Адресация execution_dir — ровно один способ:
  --exec-dir <abs>             # путь, переданный сессии при запуске (state-schema §1)
  --repo <path> --plan <id>    # производный путь  <repo>/.execution/<plan> (форма dev-loop-fs)

Зоны append — ровно одна (иначе 2 ambiguous_zone):
  --task <task-id>             # <exec_dir>/tasks/<task-id>/
  --gate                       # <exec_dir>/gate/
  --planner                    # <exec_dir>/ (корень; stem обязан быть 'planner')

Stdout: одна JSON-строка: {"ok":true,...} | {"ok":false,"reason","detail"}.
```

Валидации адресации: `--repo` — git-корень (`git rev-parse --show-toplevel`, как в
dev-loop-fs); `--exec-dir` — assertCleanAbsolute абсолютный без `..` (паттерн
`dev-loop-fs.assertCleanAbsolute`, локальная копия без импорта из dev-loop-fs);
`--plan`/`--task`/`--stem` — `assertId`-regex `^[a-z0-9][a-z0-9-]{0,63}$`; `--session` —
целое ≥ 1 (`2 bad_session`). Stem не содержит разделителей пути — защита от транзиции
`..`/`\` через флаг стем-компонента. Парсинг аргументов, `run()`/`isEntryPoint()` — по
образцу `dev-loop-fs.mjs`.

### 2.2 `append` — прогресс-строка + micro-state одним вызовом

```text
append
  --stem <token> --session <n>
  [--task <id> | --gate | --planner]
  --step <text>                # идентификатор шага (становится current_step)
  --action <text>              # что сделано
  [--artifacts <text>]         # по умолчанию '-'
  [--status running|done|failed|blocked]   # default: сохранить прежний (create → running)
  [--iteration <n>] [--branch <text>] [--worktree <text>]   # только при создании файлов
```

- Статические поля (`iteration/branch/worktree`) принимаются только когда создаётся
  micro-state; при обновлении их передача → 2 `static_fields_on_update` (fail-fast против
  дрейфа «перепиши мне контекст сессии»).
- `--ts` не существует: штамп генерируется внутри вызова (§3.5).
- Выход (update):

```json
{"ok":true,"command":"append","zone":"tasks/T1","stem":"coder-r2","session":1,
 "files":{"state":"updated","progress":"appended"},
 "status":"running","current_step":"wip-commit","heartbeat":"2026-12-10T10:05:00Z",
 "dispatch_checked":true,"report_guard":null,"stamp_flags":[]}
```

- Выход (создание, planner): `zone:"."`, `files:{state:"created",progress:"created"}`,
  `status:"running"`, `report_guard":null}; вариант без attempt/iteration/branch/worktree.
- Выход (терминальный): `"status":"done"`, `"report_guard":true`.
- Выход при кросс-чеке без находки: `"dispatch_checked":false` (+ flag
  `dispatch_unreadable` в `stamp_flags`-массиве; §3.4).

### 2.3 `stop-file` — watchdog.stop (master §3 п.8; state-schema §4a)

```text
stop-file --op create|delete
```

- `create`: создаёт пустой `<exec_dir>/watchdog.stop` (содержимое watchdog не читает —
  только факт существования); существует → `{"created":false,"already":true}`, exit 0.
- `delete`: удаляет; отсутствует → `{"deleted":false}`, exit 0 (идемпотентность — шаг
  resume обязан завершаться успехом).
- Владение не меняется: создаёт Orchestrator (pause), consume — watchdog (§4a rule 2),
  stale-удаление — resume. Команда — механический инструмент тех же шагов.

### 2.4 `watchdog-argv` — сборка строки запуска из state.yaml (read-only)

```text
watchdog-argv [--first-sec <n>] [--poll-sec <n>] [--max-lifetime-sec <n>]
```

- `--timeout-min` всегда выводится: из `budget.heartbeat_timeout_min` state.yaml
  (узкий regex), fallback 7 (как watchdog.mjs). Числовые passthrough-флаги —
  положительные целые (`2 bad_value`), иначе не включаются в argv — дефолты watchdog
  (§4a rule 1) остаются авторитетными.
- `--dir` = эффективный exec_dir; `--stop-file` = `<dir>/watchdog.stop` явно.
  Скрипт watchdog.mjs резолвится из собственного расположения (`SKILL_DIR`-паттерн).
- state.yaml отсутствует → 2 `no_state`.

```json
{"ok":true,"command":"watchdog-argv","script":"<abs>\\scripts\\watchdog.mjs",
 "argv":["--dir","D:\\dl\\p1","--stop-file","D:\\dl\\p1\\watchdog.stop","--timeout-min","7"],
 "command_line":"node \"<abs>\\scripts\\watchdog.mjs\" --dir \"D:\\dl\\p1\" --stop-file \"...\" --timeout-min 7"}
```

### 2.5 Сводка кодов выхода

| Код | Смысл | Типовые `reason` |
|---|---|---|
| 0 | done | — |
| 2 | refusal — ничего не изменено | `unknown_command`, `unknown_argument`, `missing_argument`, `ambiguous_zone`, `bad_id`, `bad_stem`, `bad_stem_zone` (не planner в `--planner`), `bad_session`, `bad_status`, `bad_op`, `bad_value`, `relative_exec_dir`, `bad_exec_dir`, `no_state` (watchdog-argv), `foreign_session`, `report_missing`, `session_closed`, `static_fields_on_update` |
| 3 | failure — начатая операция прервана | `ts_unavailable`, `ts_bad_output`, `state_write_failed`, `progress_append_failed`, `mkdir_failed`, `fs_error` |
| 4 | malformed — вход/данные не формата | причины парсера этапа 0 (`duplicate_key`, `bad_line`, …), `bad_field` (`\|` или перенос в `--step/--action/--artifacts`), `session_mismatch` (внутреннее поле `session:` файла против аргумента) |

Аргумент-домен (статус/оп/зона/числа) — 2; данные файлов и значения свободных полей — 4
(аналог `bad_item`/`unknown_event` этапа 1). Отказ любого кода 2 — blocker для агента,
обход прямой записью запрещён (Д3, SKILL.md §1.1 rule 4).

## 3. Форматы и guards

### 3.1 Прогресс-строка (`<stem>-s<seq>.progress.md`, append-only)

```text
<ISO-8601> | <step> | <action> | <artifacts>

2026-12-10T10:00:12Z | input-replay | прочитаны task.md и coder-r1.md | -
2026-12-10T10:05:00Z | wip-commit | WIP commit 3f2a11c | coder-r1-s1.progress.md
```

- 4 поля, ` | `-разделитель; `--step`/`--action` обязательны в каждой строке.
- Поле не содержит `|`, `\n`, `\r` (→ 4 `bad_field`); края обрезаются; пустые `step` → 2
  `missing_argument`; `artifacts` опущен → `-`.
- Один штамп на вызов — тот же и в `last_heartbeat` micro-state (атомарность свидетельства).
- Запись через `journal.appendLine` (open `'a'`, одна операция, EOL предыдущей строки
  сохранён; создание файла первой строкой, UTF-8 без BOM). Find/replace не используется.

### 3.2 Micro-state (`<stem>-s<seq>.state.yaml`)

Создание (coder-вариант), канонический порядок полей:

```yaml
role: coder
attempt: r2
session: 1
status: running        # running | done | failed | blocked
current_step: input-replay
last_heartbeat: 2026-12-10T10:00:12Z
iteration: 2
branch: exec/T1-r2
worktree: D:\dev-loop\p1\T1-r2
```

- `role` = stem с отрезанным `-r\d+` (`coder-r2`→`coder`, `planner`→`planner`);
  `attempt` = `-r\d+`-суффикс стема, отсутствует → поле не пишется.
- Planner-вариант (state-schema §1, agent-contracts §11, этап 0 `readData('micro')`):
  без `attempt/iteration/branch/worktree` вовсе:

```yaml
role: planner
session: 2
status: running
current_step: triage
last_heartbeat: 2026-12-10T10:00:12Z
```

  Для не-planner отсутствующие статические аргументы → `null` (микростейт — не
  `state.yaml`; правило «null с комментарием» §3 на него не распространяется; вариант
  `null  # not set` не вводим — см. ОВ-Н2…нет, ОВ-Н5).
- `--iteration/--branch/--worktree` — инертные записываемые значения (агент ретранслирует
  данные launch-контракта; скрипт не оперирует ими как путями — ОВ-Н4).
- Обновление: переписываются только `status` (при `--status`), `current_step`,
  `last_heartbeat`; остальные строки — байт-в-байт (verbatim-гарантия `state-io`,
  RawLine/ round-trip этапа 0: комментарии, EOL, CRLF-фикстура, неизвестные ключи).
  Пишется через `editDoc` → `serializeDoc` → temp+rename в каталоге цели.

### 3.3 Порядок записи внутри `append` и повтор после отказа

1. Прелюдия — читания и guards (§3.4), построение строки и edits: любой отказ — выход
   2/4/3, файлы не изменены.
2. `state-write` (temp+rename) — точка невозврата; отказ → 3 `state_write_failed`,
   ничего не записано, повтор безопасен.
3. `appendLine` progress; отказ после state → 3 `progress_append_failed`: state уже
   обновлён (снапшот), строка missing. Повтор того же вызова: state переписывается тем же
   содержимым (безвредно), строка дописывается.

Терминальное повторное обращение после частичного отказа: state уже терминальный →
`session_closed` (§3.4). Согласованная политика фиксируется в док-правке rule 8 (§5):
state снапшот несёт истину терминала, недописанная последняя строка progress —
инцидент-эвиденс, не дефект данных. Порядок «state first, progress later» выбран
против «progress first» именно чтобы повтор не создавал дублей append-only строк.

### 3.4 Guards (rule 5/7/8 §11)

| Guard | Условие | Действие |
|---|---|---|
| зона+стем | stem не `planner` при `--planner` | 2 `bad_stem_zone` |
| внутренняя согласованность файла | существующий state: поле `session:` ≠ `--session` | 4 `session_mismatch` |
| terminal (rule 8) | `--status` ∈ {done,failed,blocked}; отчёт-файл отсутствует в зоне: `<stem>.md`, planner → `plan.md` (есть `plan.md` в корне exec_dir) | 2 `report_missing` — до записи файлов; агент сначала пишет отчёт, затем вызывает `append` |
| terminal повтор | существующий state в терминальном статусе; любой дальнейший append на этот seq | 2 `session_closed` (dead/finished-сессия не «дозаписывается» — rule 7: переписывание файлов завершённой сессии запрещено; новый seq = новая пара файлов) |
| диспетч-кросс-чек | файл диспетч-контекста зоны существует и содержит поля `stem`/`session`, противоречащие аргументам | 2 `foreign_session` |

Разрешение отчёт-файла: `<stem>.md` в зоне; `integration` → `integration.md` (совпадает с
`<stem>.md`); `planner` → `plan.md`. Проверка существования — `fs.existsSync` в момент
вызова; «after (or together with) the report file exists» выполняется порядком: отчёт →
append.

Диспетч-кросс-чек (rule 5/7, «не чужие файлы», положительное подтверждение контекста):

| Зона | Файл(ы) |
|---|---|
| `--task <id>` | `<zone>/dispatch.json` |
| `--gate` | `dispatch-qa.json` (stem `qa-*`) / `dispatch-reviewer.json` (stem `reviewer-*`); префикс неоднозначен — проверяются оба валидных |
| `--planner` | `<exec_dir>/dispatch.json` (stem `planner`) |

- Совпадение stem+session → `dispatch_checked:true`.
- Файл отсутствует или не несёт полей/не парсится → НЕ отказ: `dispatch_checked:false`
  (+flag `dispatch_unreadable`). Обоснование: диспетч-книга — зона Orchestrator'а;
  блокировать liveness-запись сессии из-за чужого дефекта нельзя (rule 9: первый beat —
  до тяжёлого шага); дефекты книги ловит `liveness-check` (`no_dispatch`) и §4a
  («launch without a dispatch record is a defect»). Отказ только при позитивном
  противоречии — он и есть сигнал дрейфа.

### 3.5 Штампы и future-stamp детект (rule 6)

- Штампы генерирует только команда: `spawnSync(process.execPath, [utc-now.mjs])` в том
  же вызове, один штамп на вызов; проверка `TS_CANONICAL_RE` (lib/journal) и
  единственности строки; нарушение → 3 `ts_bad_output`, неудачный спавн → 3
  `ts_unavailable` (политика §5.3 этапа 1, здесь повторена). Класс «агент вручную
  склеил/оценил/футурировал штамп» закрывается конструктивно; ручной запуск
  `utc-now.mjs` остаётся требованием для несессий-потребителей (WAL-доки Orchestrator'а).
- Детект на чтении существующих файлов: `last_heartbeat` micro-state и штамп последней
  непустой строки progress (первое поле до `|`). Флаги в выводе:
  `stamp_flags:[{source:"state"|"progress", flag, value}]`, flag ∈
  `stamp_non_canonical` (не `YYYY-MM-DDTHH:mm:ssZ`/offset-вариант),
  `stamp_future` (> 2 ч в будущее относительно системных часов, Date.parse по Z-форме).
  Политика: не блокирует вызов (exit 0); штампы истории никогда не перезаписываются —
  progress append-only хранит их вечно; переписывание live-поля `last_heartbeat` новым
  корректным штампом — штатное обновление heartbeat, а не «тихое переписывание
  свидетельства» (уточнение формулировки rule 6 — док-правка §5). Потребитель флагов —
  агент: remark в отчёт / wake-audit (как предписывает rule 6).
- Прогресс-флаги последней строки: только если строка распалась на ≥ 4 поля; иначе строка
  не тронута (повреждённой истории note не занимается).

## 4. Зоны и `--exec-dir` (субагент-сессии)

- **Откуда путь.** Субагент стартует с cwd = worktree (state-schema §1); писать в
  `.execution/` он может только по абсолютному пути, переданному Orchestrator'ом при
  запуске. `--exec-dir` — это ровно тот самый `execution_dir` (заполнен в `state.yaml`
  §3, передаётся по обязан. 5 `roles/orchestrator.md`): исключение «пути не принимаем»
  узаконено самим state-schema §1 — «Writing there is the only operation permitted
  outside the worktree». Скрипт путь не изобретает и не интерпретирует: он не может
  выйти за его пределы, т.к. файлы выводятся конкатенацией проверенных компонентов
  (`--task` — assertId; `--stem` — компонент без разделителей; `--session` — целое).
- **Двойная форма.** Orchestrator-команды (`stop-file`, `watchdog-argv`, а также `append`
  из in-session Планировщика RUNNING-этапов, где Orchestrator сам пишет свои
  planner-файлы) работают из cwd репозитория и используют `--repo --plan` (прецедент
  dev-loop-fs). Субагент использует `--exec-dir`. Обе формы сходятся к одному
  «эффективному exec_dir»; `--exec-dir` обязан существовать и быть каталогом (иначе
  3 `fs_error` на первом обращении).
- **Launch-контракт.** Orchestrator передаёт каждому субагенту: `execution_dir`,
  seq (`--session`), stem (`--stem`), зону (`--task`/`--gate`/`--planner` по роли) — уже
  совместимо с обязан. 5 (paths of the attempt's files). В док-правке (§5) launch-контракт
  дополняется одним предложением: «наблюдаемость сессии ведётся только через
  `dev-loop-note.mjs append`».
- **Не пишет:** `dispatch.json`, `state.yaml`, `log.md`, чужие сессии/роли; всё, что
  создаёт note, — подкаталоги зоны (`tasks/<id>/`, `gate/`)mkdir при создании пары
  файлов (`mkdirSync recursive`, 3 `mkdir_failed`).

## 5. Правки канонических доков (атомарно, Д4)

| Файл | Раздел | Суть правки |
|---|---|---|
| `references/agent-contracts.md` | §11 преамбула + правила 1–10 | Пара файлов ведётся только через `dev-loop-note.mjs append` (названия флагов, форма зон, инертные статические поля). Rule 1: `--exec-dir`/`--repo --plan`. Rule 3: mtime-семантика — каждый вызов двигает оба файла. Rule 4 (stop): финальная запись — `append` (значение статуса — ОВ-Н2). Rule 5: guards `foreign_session`/`session_closed`/`session_mismatch`, отказ = blocker. Rule 6: штампы генерирует команда (ручной utc-now остаётся для WAL/Orchestrator-доков); future-флаги `stamp_flags` включаются в remark отчёта/wake-audit; перезапись live `last_heartbeat` — штатная, история штампов — progress. Rule 8: терминальный статус только `--status`, отказ `report_missing` обязателен, повтор после частичного отказа — `session_closed`. Rule 9: первый beat = первый вызов команды до тяжёлого шага. Rule 10: зона без изменений |
| `references/state-schema.md` | §1 (rules list) | Пункт о наблюдаемости-файлах: ведение через команду; субагент получает `execution_dir`, stem, session, зону при запуске |
| `references/state-schema.md` | §4a rule 1 | Командная строка запуска watchdog строится `watchdog-argv`; дефолты и пороговая логика остаются в watchdog.mjs |
| `references/state-schema.md` | §4a rule 2 | Создание/удаление watchdog.stop — `stop-file --op create|delete`; владелец (Orchestrator) и consumer (watchdog) не меняются |
| `roles/coder.md` | Responsibilities 6, 8 | Шаг-записи и финальная запись перед остановкой — через `append` |
| `roles/reviewer.md` | Authority | Свои `.progress/.state` — через `append` |
| `roles/gate-qa.md` | Authority | То же |
| `roles/integration-agent.md` | Authority | То же |
| `roles/orchestrator.md` | 5, 5a | В launch-контракт — «наблюдаемость сессии через dev-loop-note.mjs»; watchdog.stop и строка запуска watchdog — команды этапа 3; таблица прогресса (обязан. 10) без изменений |
| `commands/pause.md` | шаг 2 | Создание watchdog.stop — `stop-file --op create` (вместо прямой записи файла) |
| `commands/resume.md` | шаг 3 | Удаление stale watchdog.stop — `stop-file --op delete`; строка запуска watchdog — из `watchdog-argv` |

Master-план §5a: строка «3. Session-note» обновляется по приёмке (вне кода этапа).
Grep-проверка после правок: в §11 и roles нет остатков «вручную обнови state.yaml» для
session-файлов; ручные штампы `utc-now` упоминаются только для несессионных потребителей.

## 6. Smoke (`node scripts/dev-loop-note.smoke.mjs`)

Каркас `smoke-harness` (tmpfixtures, `check`, `refusal`, `cli`). Формат-примитивы
`journal.mjs` (progress-строки) покрыты фикстурами здесь, без правки `journal.smoke.mjs`
(регресс lib-smoke остаётся нетронутым по спискам фикстур этапа 0).

| № | Сценарий | Источник | Ожидание |
|---|---|---|---|
| 1 | Heartbeat-цикл: создание + 3 update | §11, §3.1–3.2 | создаётся полный coder-вариант; статические поля/строки verbatim; штампы `TS_CANONICAL_RE`, один штамп на вызов; `current_step` двигается; mtime обоих файлов после каждого вызова свежее |
| 2 | Rule 8 обе ветви | §11 rule 8 | отчёт существует → `done` пишется, `report_guard:true`; отчёта нет → 2 `report_missing`, оба файла байт-в-байт прежние |
| 3 | Future-stamp / non-canonical | §11 rule 6, §3.5 | fixture с offset-штампом и штампом +3 ч → `stamp_flags` (source/flag/value), exit 0, история штампов в progress сохранена, new heartbeat канонический |
| 4 | First-beat (rule 9) | §11 rule 9 | файлов нет → `created`, полная структура; dispatch отсутствует → `dispatch_checked:false`; повторные создающие вызовы со static-флагами при существующих файлах → 2 `static_fields_on_update` |
| 5 | Параллельные сессии одного stem, разные seq | §1 state-schema | s1 и s2 — независимы; append на s2 не меняет байты/mtime s1; dispatch с session=1 + append session=2 → 2 `foreign_session`; совпадение → ok |
| 6 | Planner-исключение | §11, §1 state-schema | `--planner` без attempt/iteration/branch/worktree; guard против `plan.md` (есть → done, нет → refusal); чужой stem в `--planner` → 2 `bad_stem_zone` |
| 7 | `session_closed` | §11 rule 7 | после `--status done` повторный append → 2 `session_closed`, файлы не изменены |
| 8 | stop-file цикл | §4a, pause/resume | create → файл пуст; повторный create → `already`; delete → удалён; повторный delete → `{deleted:false}` exit 0 |
| 9 | watchdog-argv | §4a rule 1 | budget→`--timeout-min N`; отсутствие поля → 7; отсутствие state.yaml → 2 `no_state`; passthrough-числа валидируются; argv/command_line состав |
| 10 | arg-surface | паттерн dev-loop-fs.smoke | неизвестные команда/флаг → 2; missing → 2; `bad_id/bad_stem/bad_session/bad_status/bad_op/bad_value`; `--exec-dir` относительный/с `..` → 2; две зоны → 2 `ambiguous_zone`; `\|`/перенос в полях → 4 `bad_field`; `--ts` не существует → 2 `unknown_argument`; `session_mismatch` fixture → 4 |
| 11 | CRLF/BOM | этап 0 §5.20–21 | CRLF-фикстура обоих файлов: appendLine/EOL соседей сохранён, round-trip нетронутых строк байт-в-байт; BOM в существующем state читается, запись без BOM |

Регресс: `node scripts/lib/state-io.smoke.mjs`, `journal.smoke.mjs`, и все смоуки уже
принятых этапов 1–2 (`dev-loop-wal.smoke.mjs`, `dev-loop-op.smoke.mjs` — по факту наличия),
`node scripts/dev-loop-fs.smoke.mjs`, `node scripts/watchdog.smoke.mjs` — зелёные; diff по
`scripts/` — только новые файлы + `lib/journal.mjs`.

## 7. DoD

1. `node scripts/dev-loop-note.smoke.mjs` — exit 0, 0 failures; в отчёте перечислены все
   фикстуры §6 (1–11).
2. Все существующие смоуки зелёные непочатые (список §6); `lib/journal.mjs` — единственный
   изменённый lib-файл, только добавление progress-примитивов (резервация этапа 0 §1).
3. `append` покрывает §11 одной операцией: два файла + один штамп; терминальный guard
   (rule 8), first-beat (rule 9), «сессия пишет только своё» (rule 5/7) — enforced кодом;
   обход прямой записью исключён формулировкой доков + refusal-семантикой.
4. Штампы — только из `utc-now.mjs` внутри вызова; `--ts` не существует (фикстура 10);
   future-stamp детект возвращает флаги и никогда не редактирует историю (фикстура 3).
5. Коды 0/2/3/4: каждая причина имеет машинный reason и маппинг
   `exitCodeOf`; одна JSON-строка stdout во всех случаях (включая ошибки).
6. `stop-file`/`watchdog-argv` покрывают master §3 п.8: pause/resume-механика и сборка
   строки запуска — из кода, значения из state.yaml.
7. node stdlib only: импорты только `node:*`; спавн utc-now — как в этапе 1.
8. Стиль и конвенции совпадают с `dev-loop-fs.mjs` (export-функции, ESM, шапка с
   контракт-ссылками, `isEntryPoint`); идентификаторы вместо путей, кроме разрешённого
   `--exec-dir`/`--repo`.
9. Док-правки §5 применены все и атомарно с кодом; grep-проверка (§5): не осталось
   ручных инструкций для session-файлов без упоминания команды.
10. Отчёт этапа: фикстуры, решения по ОВ §8, diff-обзор, обновление master §5a.

## 8. Риски и открытые вопросы

**Риски**

- **Р1. mtime-семантика на Windows**: temp+rename обновляет mtime записи, но CreationTime
  у нового inode другой; watchdog/liveness-check читают только mtime — безопасно.
  Гранулярность FAT (2 с) на temp-каталоге — не кейс (NTFS, GRACE 500 мс в watchdog).
  Риск «два вызова в одну миллисекунду» — mtime мог бы не сдвинуться; каждый вызов либо
  пишет байты (mtime двигается), либо отказывается до записи (retry агента). Мониторится
  фикстурой 1 (mtime строго возрастает между вызовами с sleep-зазором harness).
- **Р2. Конкурирующие записи**: одна сессия — один автор (агент); параллельные append
  одной сессии вне контракта. Разные seq/стемы/роли — разные файлы. Lock не вводится
  (аналог Р2/ОВ-В1 этапа 1); допущение фиксируется в док-правке rule 5.
- **Р3. BOM/EOL**: создание — UTF-8 без BOM; существующий CRLF сохраняется построчно
  (RawLine/appendLine этапа 0); BOM существующего state исчезает при первой правке —
  принято политикой этапа 0 (§4.8), зафиксировано фикстурой 11.
- **Р4. Диспетч-кросс-чек как точка сцепки с этапом 2**: кросс-чек читает только поля
  `stem`/`session` существующего формата (`agent-contracts` §12 rule 2); мягкая политика
  (отказ лишь при позитивном несовпадении) делает его устойчивым к будущей эволюции
  формата dispatch (этап 2 `dispatch-commit`).
- **Р5. Спавн utc-now на каждый вызов**: ~десятки мс; при каждом шаге каждой сессии —
  приемлемо (как в этапе 1, Р7).

**Открытые вопросы (решение с ревью; default указан)**

- **ОВ-Н1. Стем интеграционных сессий**: state-schema §7 — `integration-s*` в
  `tasks/<id>/`; комментарий в `watchdog.mjs` упоминает `reviewer-r1-integration`.
  Default: CLI прозрачен (любой валидный стем в своей зоне), отчёт-guard по `<stem>.md`;
  канон закреплять правкой только после подтверждения (иначе фикстура 5/6 не завяжется
  на один вариант).
- **ОВ-Н2. Статус сессии при stop-сигнале (pause/cancel)**: enum micro-state
  (`running|done|failed|blocked`) не содержит «stopped/paused»; терминальный статус без
  отчёта нарушает rule 8. Default: финальная запись = обычный `append` с
  `--step stopped:<pause|cancel>` и сохранением `running`; терминал — только при наличии
  отчёта. Требует ревью формулировки rule 4 §11 («пишет финальный статус» = финальная
  запись микростейта).
- **ОВ-Н3. Отсутствие dispatch-файла**: default — НЕ отказ (`dispatch_checked:false`);
  альтернатива — отказ («пока нет dispatch — не бей»). выбран первый: блокировать
  liveness из-за чужого дефекта нельзя; подтверждение с ревью.
- **ОВ-Н4. `--worktree/--branch` как инертные данные**: default — принимаются как
  записываемые значения (скрипт их не оперирует); это исключение из «только
  идентификаторы» фиксируется явно в доке команды. Альтернатива: убрать поля
  из микростейта (слом бы наблюдающих) — отвергнута.
- **ОВ-Н5. Null-политика микростейта**: default — `null` без комментария (микростейт не
  подпадает под правило §3 «null with a comment»); альтернатива — `null  # not set`.
- **ОВ-Н6. Прогресс-примитивы в `lib/journal.mjs` vs локальные хелперы**: default —
  в lib (резервация этапа 0), фикстуры в note-smoke (не трогать journal.smoke).
- **ОВ-Н7 (вне этапа).** Механизм синка деплой-копии `.agents` (мастер-риск 5).

## 9. Порядок реализации

Каждый шаг закрывается зелёным поднабором смоука (§6), верификация не откладывается.

1. **Каркас CLI**: parseArgs (адресация, зоны, валидации, локальные `assertId`/
   `assertCleanAbsolute`), `run`/`isEntryPoint`, хелпер штампа (spawn utc-now, проверка
   TS_RE). Вердификация: смоук стартует; arg-surface (фикстура 10) зелёный;
   `--exec-dir`/`--repo --plan` обе формы резолвятся.
2. **lib-примитивы progress-строки** (journal.mjs): `formatProgressLine`/
   `parseProgressLine` + `bad_field`-правила. Вердификация: форматные/отказные кейсы в
   note-смоке.
3. **`append` — создание пары (first beat)**: canonical micro-state (coder/reviewer/qa/
   integration/planner-варианты), первая строка, static-флаги. Вердификация: фикстуры 4,
   1 (первый вызов), 6 (planner-создание).
4. **`append` — обновление**: динамические поля, verbatim-сохранение, один штамп на
   вызов, static-запрет. Вердификация: фикстура 1; CRLF/BOM (11).
5. **Guards**: terminal rule 8 (`report_missing`), `session_closed`,
   `session_mismatch`, диспетч-кросс-чек (`foreign_session`, `dispatch_checked`).
   Вердификация: фикстуры 2, 5, 7.
6. **Future-stamp детект** (§3.5, флаги в выводе). Вердификация: фикстура 3.
7. **`stop-file`**. Вердификация: фикстура 8.
8. **`watchdog-argv`** (узкий regex budget, passthrough, fallback 7). Вердификация:
   фикстура 9.
9. **Полный прогон + регресс**: note-смок целиком; все смоуки §6; обзор diff
   (`scripts/` — новые файлы + journal.mjs).
10. **Док-правки (§5) тем же коммитом**; перекрёстная проверка ссылок (§11 ↔ команда,
    §4a ↔ stop-file/watchdog-argv, pause/resume ↔ команды); grep-проверка остатков
    ручных инструкций.
11. **Отчёт и передача на приёмку**: фикстуры, решения ОВ, статус master §5a;
    деплой-синк `.agents` — вне этапа (ОВ-Н7).

## 10. Финальные решения open-questions 2026-12-11 (приоритет над §3–§9)

Источник: `docs/plans/dev-loop-scripts-open-questions.md`, решения 8, 9 и раздел
«Правки, которые эти решения вносят в планы/доки». Где §3–§9 противоречат этому
разделу — действует §10.

### 10.1 Статус `stopped`

- Micro-state enum: `running | done | failed | blocked | stopped`.
- `dev-loop-note.mjs append --status stopped` — легальная финальная запись
  stop-сигнала (pause/cancel); report-guard rule 8 для `stopped` не применяется.
- `stopped` — терминальный для `session_closed`: повторный append в ту же пару
  файлов → 2 `session_closed`; новый seq — новая пара.
- Stage 0 `state-io` micro-дескриптор аддитивно принимает `stopped`.
- Watchdog уже считает «не running = завершена»; правило документируется в
  `agent-contracts` §11 / `state-schema` §1, код watchdog не меняется.
- ОВ-Н2 default «финальная запись = running + step stopped» заменён на
  `--status stopped`.

### 10.2 Стем `integration`

- Канонический стем Integration Agent — `integration`; файл отчёта —
  `<stem>.md` = `integration.md`; зона `--task <id>`.
- `agent-contracts` §11, `roles/integration-agent.md`, `roles/orchestrator.md`
  launch-контракт фиксируют `integration`.
- CLI остаётся прозрачным для валидных стемов; специальной ветки `integration`
  не требуется (report-guard уже `<stem>.md`).

### 10.3 Подтверждённые H4–H6

- H4: `--worktree/--branch` — инертные записываемые значения.
- H5: `null` в micro-state без комментария.
- H6: progress-примитивы (`formatProgressLine`/`parseProgressLine`) — в
  `lib/journal.mjs`, фикстуры — в note-smoke.

### 10.4 Executor specialization

- Решение 10 уже применено в этапе 2; stage 3 не вводит домен-полей и
  domain-валидации.

### 10.5 DoD-добавление

- Smoke: `--status stopped` (create/update), повторный append → `session_closed`,
  watchdog-argv/поведение не меняются; `integration` stem/report-guard.
- Stage 0/1/2 smoke зелёные после аддитивного enum-расширения.

## 11. Приёмка (2026-12-11)

- Статус: approved. Note smoke 133/133; регресс op 188/188, WAL 131/131,
  state-io 150/150, journal 106/106, fs 68/68, watchdog 10/10.
- Независимое ревью: PASS без BLOCKING/MAJOR. Проверены §6 (1–11) + §10.5:
  heartbeat, rule 8, `stopped`, `session_closed`, future-stamp, dispatch-кросс-чек,
  planner, stop-file, watchdog-argv, arg-surface, CRLF/BOM, `integration` stem.
- §10 решения применены: enum `stopped`, `integration` stem, H4–H6.
- Известные MINOR/INFO follow-up: F1 (prototype-имена в arg-surface: `toString` →
  exit 3, `constructor x` молча принят), F2 (нестроковый `last_heartbeat` не
  флагуется), F3 (`cancel.md` всё ещё пишет `watchdog.stop` напрямую), F4
  (`agent-contracts` §12 dispatch stem без integration-исключения), F5 (§11 не
  фиксирует create-only инертные флаги). Не блокируют этап 4.
