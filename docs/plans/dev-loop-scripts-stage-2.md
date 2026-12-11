# План этапа 2 — Guards + dispatch (dev-loop-op.mjs)

- status: approved (2026-12-11)
- date: 2026-12-10
- role: senior-developer, specialization: backend
- master-план: `docs/plans/dev-loop-scripts-plan.md` (этап 2 в таблице §5; решения Д1–Д4; сквозные правила §6)
- план этапа 0: `docs/plans/dev-loop-scripts-stage-0.md` (API lib: `errors.mjs`, `state-io.mjs`, `journal.mjs`, smoke-harness; политика парсинга §5)
- план этапа 1: `docs/plans/dev-loop-scripts-stage-1.md` (CLI `dev-loop-wal.mjs`: append/apply-state/state-write/check/recover/marker/index; транзакция §3.1; суффикс `ops=`; timestamp policy; ОВ-В1..В4)

---

## 1. Цель и границы

**Цель.** Таблицы переходов state-machine §2/§4 и dispatch-вычисления STEP_01/STEP_02
становятся кодом: guard-валидация переходов, счётчики и капы, выбор кандидатов запуска,
target-резолюция resume. Новый CLI `scripts/dev-loop-op.mjs` (входной скрипт по Д1).
Каждая мутация state — через `dev-loop-wal.mjs` этапа 1 (append + apply-state в одной
транзакции, точка невозврата после appendLine); `dev-loop-op` сам state.yaml и log.md
не пишет ни одной строкой.

**Входит:**

- `scripts/dev-loop-op.mjs` — CLI: `transition`, `dispatch-plan` (read-only),
  `dispatch-apply`, `retry-check` (read-only), `resume-target` (read-only).
- `scripts/lib/transitions.mjs` — таблицы переходов как данные (задача/цикл), clauses,
  forbidden-список, маппинг строк на WAL-событие + Edit-шаблоны.
- `scripts/lib/guards.mjs` — чистые предикаты guard'ов (формулы над state/log), deps-граф
  (продвижения, детект циклов), areas-check, слоты.
- `scripts/dev-loop-op.smoke.mjs` — фикстуры §7.
- Правки канонических доков (§6 плана), атомарно с кодом.

**НЕ входит (якорь на этап):**

- `report-check` (presence/consistency полей отчётов) — этап 4; здесь evidence-флаги
  проверяют только существование файла-источника, не содержимое.
- `session-note` (progress/micro-state) — этап 3.
- batch: резолюция/каскад/бухгалтерия — этап 7 (batch-schema §4-5 — контекст: item-циклы
  исполняются теми же командами, отдельного batch-входа в этапе 2 нет).
- Маркеры (`command-launch.marker`), журнал (`loop-log`), index.md-записи, recovery —
  этап 1; этап 2 их потребляет (`index` чтение для lane-guard, `check`-семантика
  инкапсулирована в мутациях этапа 1).
- Git-механика (worktree-add/remove, squash-merge, commit, staging, проверка «в дереве»),
  meta/substantive-классификация план-базы (git log) — этап 6 (+существующий
  `dev-loop-fs.mjs`); этап 2 только фиксирует их результат в state через флаги-аргументы
  (`--branch`, `--worktree`, evidence).
- Запуск сессий агентов, dispatch.json-записи, watchdog, уведомления — остаётся за
  Orchestrator'ом/этапами 3/5. Валидация содержимого отчётов (verdict-корректность) —
  этап 4.
- Расширение существующих `dev-loop-fs.mjs` и lib-модулей этапов 0-1: потребление без правок.

**Принципы (мастер §6):** node stdlib only; идентификаторы (`--repo`, `--plan`, `--task`),
не пути управляемых файлов; одна JSON-строка на stdout; коды 0 ok / 2 refusal / 3 failure /
4 malformed; отказ — blocker для агента (не обходить прямой записью state — правило этапа 1).

## 2. CLI: команды, аргументы, вход/выход, коды выхода

```text
node dev-loop-op.mjs <command> [flags]

Общие флаги: --repo <path> (cwd по умолчанию), --plan <id>, --dry-run (мутирующие).
Идентификаторы: assertId (^[a-z0-9][a-z0-9-]{0,63}$), как в dev-loop-fs/этапе 1.
Stdout: одна JSON-строка во всех случаях: {"ok":true,...} / {"ok":false,"reason","detail",
  "guards_failed":[...]?} / {"dry_run":true,"would":...}.
```

Выход из строя чтения state/log — 4 (причины парсера этапа 0) / 3 (fs);
предусловие WAL-консистентности у мутаций — 2 `incomplete_state`/`state_log_inconsistent`
(семантика этапа 1 §2.2; state.last ≠ logMax → «сначала check/recover»).

### 2.1 Сводка кодов выхода

| Код | Смысл | Типовые `reason` |
|---|---|---|
| 0 | done (или read-only отчёт) | — |
| 2 | refusal — ничего не изменено, и не будет | `unknown_command`, `unknown_argument`, `missing_argument`, `bad_id`, `bad_level`, `bad_to`, `bad_clause`, `no_state`, `bad_from`, `unknown_transition`, `forbidden_transition`, `evidence_missing`, `evidence_not_found`, `evidence_bad_ref`, `guard_failed` (с `guards_failed[]`), `incomplete_state`, `state_log_inconsistent`, `no_pending` (dispatch-apply promote: список пуст) |
| 3 | failure — начатая операция прервана | `spawn_failed` (apply-state этапа 1 не запустился/упал не по refused-коду), `fs_error`, причины этапа 1 (`append_failed`, `state_write_failed`, `ts_unavailable` — проксируются) |
| 4 | malformed | причины парсера этапа 0 (`duplicate_key`, `version_unknown`, …), `bad_json`, `bad_value` |

`--dry-run`: `transition`, `dispatch-apply` вычисляют guard'ы и Edit-шаблоны, ничего не
пишут и не спавнят apply-state → `{"dry_run":true,"would":{...}}`; exit 0 при прохождении
guard'ов, 2 при отказе. Read-only команды (`dispatch-plan`, `retry-check`, `resume-target`)
без `--dry-run` (неизвестный флаг → 2 `unknown_argument`).

### 2.2 `transition` — валидация guard'ов и применение перехода

```text
transition --plan <id>
   --to <STATUS>                       # цель (по таблице §2/§4); from — из state.yaml
   [--level task|loop]                 # выводится из --task; явный --level для loop-переходов
   [--task <task-id>]                  # task-переход
   [--clause <name>]                   # выбор ветки мульти-причинного перехода (см. §3.2);
                                       # без --clause однозначная строка; иначе 2 bad_clause
   [--evidence <path|event:<id>>]...   # внешний факт; повторяемый; см. §4
   [--branch <name>] [--worktree <w>]  # запуск попытки (REWORK→RUNNING / READY→RUNNING):
                                       # имя ветки (валидация шаблоном state.git_templates),
                                       # путь worktree из вывода dev-loop-fs worktree-add
   [--detail <text>]                   # причина/факты; одна строка, \n → отказ (ОВ-В4)
```

Секвенция (точная, §5 плана):

1. Чтение state.yaml (state-io) + log.md (journal) — чистые чтения.
2. WAL-предусловие: `state.last_applied_event_id` = max id log.md (как §2.2 этапа 1);
   иначе 2 `incomplete_state` (маршрут `dev-loop-wal.mjs check`→`recover`).
3. Резолюция строки: level (task ⇒ строки §4 по `--task`, from = статус задачи; loop ⇒ §2,
   from = status цикла). Пара отсутствует в таблице → `unknown_transition`; в
   forbidden-списке → `forbidden_transition`; from не совпал (state ушёл) → `bad_from`.
4. Вычисление guard'ов строки/clause (§3): все считаются, все отказа собираются;
   хотя бы один отказ → 2 `guard_failed` + `guards_failed[]` (полный список машинных причин
   в одном ответе — агент видит весь набор, а не первый).
5. Evidence-check §4: для каждой clause с внешним фактом — флаг обязателен и проверяем;
   отказ → 2 `evidence_missing`/`evidence_not_found`.
6. Вычисление Edit[] по шаблону строки (status, счётчики, branch/worktree), свежие штампы —
   только этап 1 (utc-now спавн внутри apply-state; здесь штампов нет).
7. Спавн `dev-loop-wal.mjs apply-state` (одна транзакция этапа 1: append строки с `ops=` →
   запись state → верификация). Аргументы 1:1: `--event <событие строки>`, `--task`,
   `--detail "<FROM>→<TO> <факты> [evidence=…]"`, `--set`/`--bump` из Edit[].
8. Выход — прокс apply-state:

```json
{"ok":true,"command":"transition","plan":"p1","level":"task","task":"T1",
 "from":"RUNNING","to":"REVIEW","clause":"coder_done","event":"TRANSITION","event_id":47,
 "edits":[{"op":"set","path":"tasks[id=T1].status","value":"REVIEW"}],
 "state":{"last_applied_event_id":47}}
```

Не-мутирующие отказы (шаги 1-5) не требуют отката — точки невозврата нет. После успешного
spawn (шаг 7) невозврат внутри apply-state этапа 1; кра dev-loop-op между вызовами
multi-раунда (dispatch-apply) закрыт идемпотентностью (§2.4).

### 2.3 `dispatch-plan` — READ-ONLY расчёт раунда dispatch (STEP_01.1-3)

```text
dispatch-plan --plan <id>
```

Читает state.yaml (+log для консистентности) и `tasks/<id>/task.md` каждого
рассматриваемого кандидата (раздел `## Executor specialization`; парсер — секция-regex,
валидация содержимого — этап 4). Не мутирует ничего (exit 0 всегда, кроме 3/4 на чтении).

Вычисления (правило STEP_01 verbatim):

1. **promotions**: PENDING-задачи, у которых ∀d ∈ depends_on: status DONE → в promo-список
   (READY-кандидаты после применения). deps не существует → `dep_missing` в rejected;
   deps-граф с циклом среди PENDING (DFS, включая self-dep) → вся цикловая группа в
   rejected с `dep_cycle` (детект — read-only, разблокировка — дефим plan'а).
2. **candidates**: из pool (READY ∪ promotions) по каждому: слот (число RUNNING <
   `budget.max_parallel`), пересечение areas с RUNNING-задачами пусто, домен-атрибут
   task.md присутствует и валиден (закрытый список §4 плана; иначе — BLOCKED-маршрут
   STEP_01.3). Порядок выбора — детерминированный порядок задач в state.yaml; запуск
   «жадный»: candidate-список в пределе слотов, конфликтующие (по areas) — первый
   по порядку, остальные → rejected `areas_conflict`. Слоты и areas пересчитываются
   с учётом уже принятых в этом же ответе candidates-launch.
3. **rejected[]**: `{task, reason}` — каждая причина машинная (`slot_full`,
   `areas_conflict`, `domain_invalid`, `dep_missing`, `dep_cycle`).
4. **route-подсказка**: `launches_possible` / `waiting_active` (есть RUNNING, свободных
   кандидатов нет) / `all_blocked` (STEP_07: нет неполных вне BLOCKED) /
   `all_done` (STEP_08). Подсказка — не решение: маршрут исполняет Orchestrator.

```json
{"ok":true,"command":"dispatch-plan","plan":"p1",
 "promotions":[{"task":"T3","depends_on":["T1","T2"]}],
 "candidates":[{"task":"T1","branch":"exec/T1-r1","agent":"coder/backend","areas":["src/auth"],
                "iteration_new":1,"session_new":1}],
 "rejected":[{"task":"T5","reason":"slot_full","detail":"RUNNING=3, max_parallel=3"},
             {"task":"T7","reason":"areas_conflict","detail":"[src/auth] ∩ RUNNING(T1)=[src/auth]"}],
 "route":"launches_possible"}
```

`iteration_new`/`session_new` вычисляются по формулам §3.3 (первый вход / re-entry).

### 2.4 `dispatch-apply` — применение раунда через WAL

```text
dispatch-apply --plan <id> --op promote --tasks <csv>          # PENDING→READY (§4)
dispatch-apply --plan <id> --op launch --task <id>
        [--branch <name>] [--worktree <path>] [--evidence <…>] # READY→RUNNING (+branch/worktree)
```

- `promote`: по каждому task-у — один вызов apply-state (event TRANSITION, edit set
  status READY). Частичное применение по краху между вызовами легально и видно в state;
  повторный вызов для уже готовой задачи → 2 `bad_from` (переход PENDING→READY не
  применим) — идемпотентность перезапуска раунда: агент перечитывает dispatch-plan.
  Альтернатива «один batch-событий» (одна строка на N задач) отклонена: subject
  TRANSITION — task-id (§4 examples), мульти-subject ломает grep'уемость и replay.
- `launch`: guard'ы READY→RUNNING (§3.2: slot_free, areas_clear, domain_valid —
  пересчитываются заново на момент применения!), вычисление iteration_new/session_new;
  edits: set status RUNNING, set iteration=iteration_new, bump session (или set 1 при
  первом входе — §3.3), set infra_retries=0, set branch, set worktree; event TRANSITION.
  `--branch` обязан матчить шаблон `git_templates.task_branch` (guard branch_template);
  `--worktree` — путь из вывода `dev-loop-fs.mjs worktree-add` (внутри-зонная проверка —
  fs-check остаётся отдельным шагом). Сессию/dispatch.json запускает Orchestrator
  (вне команды); dispatch.json — по-прежнему вручную-агентская запись (agent-contracts
  §12 rule 2 — вне этапа 2).
- Общий guard обоих op: WAL-предусловие §2.2.2; `--dry-run` поддержан.

### 2.5 `retry-check` — READ-ONLY решение по infra-retry (STEP_02.4, preconditions step 0)

```text
retry-check --plan <id> --task <id>
```

- Читает state; отдаёт решение по §5.2: `infra_retries < 2` →
  `{"allowed":true,"next_action":"infra_retry","infra_retries":1,"cap":2,
    "next_session":2}`, иначе → `{"allowed":false,"route":"BLOCKED(EXTERNAL)",
    "reason":"infra_cap_exhausted"}`.
- Это preview того же guard'а, что в строке `RUNNING→RUNNING (infra)` — одна формула
  (§3.1 `infra_retry_lt_cap`), две точки входа (read-only решение STEP_02.4 / step 0
  pending-restart; сама мутация — `transition --task T --to RUNNING` при текущем
  RUNNING, event INFRA_RETRY).
- Task не в RUNNING → 2 `bad_from` (infra-retry легален только из RUNNING).

### 2.6 `resume-target` — target-резолюция + preconditions (`commands/resume.md` шаги 2-3)

```text
resume-target --plan <id>
```

- from `PAUSED`: target = `paused_from` (валидная цель ∈ {RUNNING, GATE}; поле null/невалидное
  → 2 `target_mismatch`).
- from `BLOCKED`: origin восстанавливается из log.md — последнее loop-событие,
  ведущее в BLOCKED (деталь TRANSITION вида `<STATUS>→BLOCKED`: PLANNING→ / PLANNED→ /
  dev-фаза). Регламент: `RUNNING|GATE→BLOCKED` → RUNNING; `PLANNING→BLOCKED` → PLANNING;
  `PLANNED→BLOCKED` → PLANNED. Событие не найдено (легаси/ручная запись) → 2
  `origin_undecidable` (решение Orchestrator'а; ОВ-В6).
- Preconditions: активные blocker-записи в state.yaml (`task` ∈ задач ∪ {loop}) — непусто →
  `{"preconditions_ok":false,"active_blockers":[...]}` (exit 0, read-only; reject делает
  команда resume по §2 resume). Для target RUNNING/GATE — пусто; для PLANNED — не требуется.
- Дополнительно: `paused_from`-цель, блокеры только при BLOCKED; read-only всегда.

### 2.7 Альтернативы состава команд (отклонённые)

- **Один `dispatch` (plan+apply двумя sub-op)** — соединяет read-only и мутацию в одной
  команде; agent'у нужен read-only вызов сам по себе (STEP_01 до/после worktree-add) и
  dry-run; оставляем раздельно `dispatch-plan`/`dispatch-apply`.
- **`retry-apply` отдельной мутацией** — дублирует строку `RUNNING→RUNNING` таблицы;
  выбран единый вход `transition` (ОВ-В8).
- **`reset-check` отдельно** — Reset-триггер умещается в guard'ы строки REVIEW→REWORK
  (§3.1 `reset_performed`) + фиксация resets[] через apply-state; отдельная команда не
  несёт нового решения.
- **`blocker-report` в этапе 2** — append блокера + BLOCKER_REPORTED уже закрывается
  `dev-loop-wal.mjs apply-state --append blockers --event BLOCKER_REPORTED` (авто
  event_id/since этапа 1); этап 2 только guard'ом `blocker_recorded` требует, чтобы
  запись была до перехода в BLOCKED.

Именование: master-строка §5 говорит «dispatch-commit»; план фиксирует `dispatch-apply`
(парно к `dispatch-plan`; apply-state-параллель). Приёмка этапа обновляет слово в составе
статус-правки master §5/§5a — без изменения решений.

## 3. Guard-таблицы в коде

### 3.1 Представление — данные + именованные предикаты

`lib/transitions.mjs` — таблицы массивами (не switch): smoke обязан уметь перечислить
каждую строку (fixture-требование «таблица переходов целиком»). Строка:

```js
{ level:'task', from:'REVIEW', to:'REWORK',
  clauses:[ { name:'review_rework', guards:['iteration_lt_max'],
              evidence:'reviewer_rework_report', event:'TRANSITION',
              edits:[{op:'set',path:'…status',value:'REWORK'}] },
            { name:'iteration_limit', guards:[],      // без guard'а-капа
              evidence:'reviewer_rework_report',
              blocker:{category:'EXTERNAL', note:'iteration limit'},
              event:'TRANSITION', edits:[…BLOCKED…] } ] }
```

- **guards** — имена предикатов из `lib/guards.mjs`: чистые функции
  `(ctx) => true | reason` (ctx: state data, task, args, log-facts). Ни одного guard'а
  «в теле кода» вне таблицы.
- **clauses** — мульти-причинные переходы (один from→to, разные поводы). Без `--clause`:
  однозначная clause; неоднозначность → 2 `bad_clause` с перечнем.
- **forbidden** — явный список пар (диагностика точнее «не в таблице»):
  task: `DONE→*`, `BLOCKED→RUNNING` (task-возврат только через READY), `COMPLETED/CANCELLED→*`;
  loop: `COMPLETED→*`, `CANCELLED→*`, `PLANNED→PAUSED` (§1: «PLANNED is not reachable from
  PAUSED»-обратное), `INIT→*` (INIT не персистентен). Всё прочее вне таблицы —
  `unknown_transition` (код 2). Списки закрыты навечно в ранге ОВ-7 этапа 1:
  новая строка таблицы = PR (код + правка доков), опций расширения нет.
- **event/edits** — каждая строка несёт имя WAL-события (закрытый список этапа 1) и
  Edit-шаблон; маппинг один к одному на флаги apply-state.
- Альтернатива «таблица в JSON-конфиге» отклонена: список закрыт на уровне кода (как
  LOG_EVENTS), внешнее расширение без PR невозможно по определению.

### 3.2 Таблица task-переходов (зеркало state-machine §4)

Сокращения guard'ов: `deps_done`, `slot_free`, `areas_clear`, `domain_valid`,
`iteration_lt_max`, `iteration_ge_max`, `infra_lt_cap`, `infra_ge_cap`, `reset_performed`,
`branch_template`, `blocker_recorded(<cat>)`, `unblock_recorded`, `last_blocker_external`.

| from→to | clause | guards (формулы §3.4) | evidence | event | edits |
|---|---|---|---|---|---|
| PENDING→READY | default | `deps_done` | — | TRANSITION | `set status=READY` |
| READY→RUNNING | default | `slot_free`, `areas_clear`, `domain_valid`, `branch_template` | — | TRANSITION | `set status=RUNNING`, `set iteration=first_or_keep`, `set-or-bump session`, `set infra_retries=0`, `set branch`, `set worktree` |
| READY→BLOCKED | `domain_invalid` / `prelaunch_blocker` | — | отчёт/факт задачи | BLOCKER_REPORTED*→TRANSITION | blocker + `set status=BLOCKED` |
| RUNNING→REVIEW | `coder_done` | — | кодер-отчёт done (файл) | TRANSITION | `set status=REVIEW` |
| RUNNING→REWORK | `coder_failed` | `iteration_lt_max` | кодер-отчёт failed | TRANSITION | `set status=REWORK` |
| RUNNING→BLOCKED | `coder_blocked` | `blocker_recorded(PLAN\|EXTERNAL)` | кодер-отчёт blocked | TRANSITION | `set status=BLOCKED` |
| RUNNING→BLOCKED | `iteration_limit` | `iteration_ge_max` | кодер-отрёт failed | TRANSITION | `set status=BLOCKED` |
| RUNNING→RUNNING | `infra_retry` | `infra_lt_cap` | факт прерывания (SESSION_INTERRUPTED в log/event-ref) | INFRA_RETRY | `bump infra_retries`, `bump session` |
| RUNNING→BLOCKED | `infra_exhausted` | `infra_ge_cap`, `blocker_recorded(EXTERNAL)` | факт прерывания | TRANSITION | `set status=BLOCKED` |
| REVIEW→REWORK | `review_rework` | `iteration_lt_max`, `reset_performed` | ревью-отчёт rework | TRANSITION | `set status=REWORK` |
| REVIEW→BLOCKED | `review_blocked` | `blocker_recorded(PLAN\|EXTERNAL)` | ревью-отчёт blocked | TRANSITION | `set status=BLOCKED` |
| REVIEW→BLOCKED | `iteration_limit` | `iteration_ge_max` | ревью-отчёт rework (маршрут STEP_03) | TRANSITION | `set status=BLOCKED` |
| REVIEW→REWORK | `plan_update` | — | TASK_UPDATED в log (event-ref) | TRANSITION | `set status=REWORK`, `set infra_retries=0` |
| REVIEW→INTEGRATION | `review_pass` | — | ревью-отчёт pass (файл) | TRANSITION | `set status=INTEGRATION` |
| REWORK→RUNNING | default | `branch_template` | — | TRANSITION | `bump iteration`, `set session=1`, `set infra_retries=0`, `set branch`, `set worktree` |
| ~~REWORK→REWORK~~ | ~~plan_update~~ | — | — | — | Удалено: нет строки в state-machine §4; код даёт `unknown_transition` |
| INTEGRATION→INTEGRATED | `staged_green` | — | факт: merge прошёл + тесты зелёные (файл/сводка) | TRANSITION | `set status=INTEGRATED` |
| INTEGRATION→REWORK | `tests_red` | `iteration_lt_max` | факт: тесты красные + триаж Planner'а | TRANSITION | `set status=REWORK` |
| INTEGRATION→BLOCKED | `integration_unresolved` | `blocker_recorded(PLAN)` | integration-отчёт unresolved | TRANSITION | `set status=BLOCKED` |
| INTEGRATED→DONE | `integration_pass` | — | факт: ревью pass + коммит создан (этап 6) | TRANSITION | `set status=DONE` |
| INTEGRATED→REWORK | `integration_fail` | — | факт: ревью fail + триаж в scope задачи | TRANSITION | `bump iteration` |
| INTEGRATED→BLOCKED | `plan_outside` | `blocker_recorded(PLAN)` | триаж | TRANSITION | `set status=BLOCKED` |
| INTEGRATED→BLOCKED | `iteration_limit` | `iteration_ge_max` | триаж | TRANSITION | `set status=BLOCKED` |
| INTEGRATED→REWORK | `plan_update` | — | TASK_UPDATED в log | TRANSITION | `set infra_retries=0` |
| BLOCKED→READY | `unblock` | `last_blocker_external`, `unblock_recorded`, `iteration_lt_max` | UNBLOCK в log (event-ref) | TRANSITION | `set status=READY` |
| RUNNING→REWORK | `plan_update` | — | TASK_UPDATED в log | TRANSITION | `set infra_retries=0` |
| INTEGRATION→REWORK | `plan_update` | — | TASK_UPDATED в log | TRANSITION | — |

\* `READY→BLOCKED` (дефикс-строка §6.2): блокер пишется отдельным apply-state вызовом
(BLOCKER_REPORTED); в таблице — clause с `blocker_recorded`. Т.е. один вызов команды —
одно WAL-событие; «blocker → transition» — связка двух вызовов (см. §5).

Терминальность/капы: DONE — только forbidden-исключение; iteration-лимит enforced
строками `iteration_lt_max`/`iteration_ge_max` (блокирующие края rework-переходов — как в
§4: literal `iteration < max` на входе в REWORK; альтернатива «гармонизировать» на
REWORK→RUNNING отклонена: код зеркалит текст таблицы, не переписывает его). `plan_update` —
строки массового переезда RUNNING/REVIEW/INTEGRATION/INTEGRATED→REWORK по TASK_UPDATED
(§4 абзац «Plan vN+1…»): дефикс — кодифицированы как clauses, а не проза.

### 3.3 Формулы вычислимых guard'ов (lib/guards.mjs)

| Guard | Формула (по state data; n — задача) | Отказ-причина |
|---|---|---|
| `deps_done` | ∀d ∈ n.depends_on: ∃t: t.id=d ∧ t.status=DONE | `deps_incomplete` (перечень недоделанных)` / `dep_missing` |
| `slot_free` | #{task.status=RUNNING} < budget.max_parallel | `slot_full` (числа в detail) |
| `areas_clear` | n.areas ∩ ⋃{areas(t): t.status=RUNNING} = ∅ | `areas_conflict` |
| `domain_valid` | task.md `## Executor specialization`: присутствует, не пуст, домен ∈ закрытый список (default {backend, frontend} — как в доке; ОВ-В5) | `domain_invalid` / `domain_missing` |
| `iteration_lt_max` | n.iteration < budget.max_iterations_per_task (literal §4-строк входа в REWORK) | `iteration_max` |
| `iteration_ge_max` | n.iteration ≥ budget.max_iterations_per_task (clause BLOCKED по лимиту) | — (это условие-квалификатор; отказ → `bad_clause`) |
| `infra_lt_cap` | n.infra_retries < 2 (константа §5.2; ОВ-В7 — конфигурируемость) | `infra_cap_exhausted` |
| `reset_performed` | iteration ∉ {5,10} ∨ n.resets ∋ iteration | `reset_required` |
| `branch_template` | (если задан --branch/строки launch) имя == resolve(git_templates.task_branch, {task-id, iteration_new}) | `branch_template` |
| `blocker_recorded(cat)` | ∃blockers[]: task=n ∧ category∈cat (для loop: task='loop') | `blocker_missing` |
| `last_blocker_external` | последний BLOCKER_REPORTED события log для задачи (без последующего UNBLOCK) имеет category=EXTERNAL | `blocker_terminal` |
| `unblock_recorded` | ∃log-строка event=UNBLOCK, subject=n, id ≥ id последнего BLOCKER_REPORTED | `unblock_missing` |
| `first_or_keep` (edit-формула, не guard) | iteration_new = n.iteration > 0 ? n.iteration : 1; session_new = n.session > 0 ? n.session+1 : 1 (первый вход §5.1; re-entry §5.2, §1 state-schema: session seq +1 на «resume of an interrupted attempt») | — |
| `tasks_all_done` | ∀t: status=DONE | `tasks_not_all_done` |
| `no_executable` | ∀t неполных (≠DONE): status=BLOCKED ∧ нет RUNNING | `executable_exists` |
| `preconditions_completed` | ∀p ∈ precondition_cycles: status(state.yaml of p) = COMPLETED | `precondition_incomplete` |
| `plan_base_intact` | state.plan_base == git rev-parse base_branch (HEAD) | `plan_base_drift` |
| `approval_recorded` | ∃log: event=APPROVAL, subject='loop' | `approval_missing` |
| `plan_fixed` | planning_ref ≠ null ∧ plan_base ≠ null | `plan_unfixed` |
| `target_is_paused_from` | `--to` == state.paused_from (resume из PAUSED) | `target_mismatch` |
| `blocked_origin` | вычисление `resume-target`/clause BLOCKED→* по log-фактам | `origin_undecidable` |
| `dev_lane_free` | по .execution/index.md: нет чужого cycle в {RUNNING, GATE, PAUSED, dev-BLOCKED} (вход Running-классов); BLOCKED-dev сам владеет лейном — выход держит его же | `dev_lane_busy` |
| `planning_lane_free` | по index.md: нет иного cycle в PLANNING | `planning_lane_busy` |
| `blocked_origin_matches` | для BLOCKED→PLANNING/PLANNED: recovered-origin == clause-цели | `origin_mismatch` |
| `unblock_loop` | ∀ blockers(task='loop') сняты (∄ записей) ∧ UNBLOCK в log | `blockers_active` |

`plan_base_intact` использует один `git rev-parse` (прецедент git-вызовов dev-loop-fs);
meta/substantive-классификация диапазона — вне этапа 2 (exec continuation сам перефиксирует
plan_base через apply-state, затем `transition` проходит).

### 3.4 Таблица loop-переходов (зеркало state-machine §2)

| from→to | clause | guards | evidence | event |
|---|---|---|---|---|
| READY→PLANNING | default | `approval_recorded`, `planning_lane_free` | — | TRANSITION |
| PLANNING→RUNNING | default | `plan_fixed`, `dev_lane_free` | план создан, PLAN_READY выслан, артефакт-коммит §7a | TRANSITION |
| PLANNING→PLANNED | default | — | PLAN_READY в loop-log (event-ref), `/dev-loop plan`-контекст | TRANSITION |
| PLANNED→RUNNING | default | `preconditions_completed`, `plan_base_intact`, `dev_lane_free` | — | TRANSITION |
| PLANNED→BLOCKED | `gate_exhausted` / `planning_problem` | — | факт + blocker(loop) | BLOCKER_REPORTED*→TRANSITION |
| PLANNING→BLOCKED | default | — | факт + blocker(loop) | TRANSITION |
| RUNNING→GATE | default | `tasks_all_done` | — | GATE_ROUND (bump gate_rounds_used+1) |
| RUNNING→BLOCKED | `no_executable` | `no_executable`, `blocker_recorded(любой)` | — | LOOP-семантика: TRANSITION + blockers(loop) |
| GATE→COMPLETED | default | — | оба gate-отчёта pass (файлы gate/*.md; содержимое — этап 4) | TRANSITION |
| GATE→RUNNING | `follow_up` | `gate_rounds_lt_max` (г.г.used < max) | follow-up созданы (PLAN_UPDATED в log/event-ref) | TRANSITION |
| GATE→BLOCKED | `rounds_exhausted` | — (квалификатор г.г.used ≥ max) | escalation-факт + blocker(loop) | TRANSITION |
| RUNNING→PAUSED | default | — (fs-check/pause-протокол — вне) | стоп-протокол исполнен | PAUSED (set paused_from) |
| GATE→PAUSED | default | — | — | PAUSED (set paused_from) |
| PAUSED→RUNNING | default | `target_is_paused_from`, `dev_lane_free` | state/log/git checks (WAL-предусловие входит; git-часть — evidence) | RESUMED |
| PAUSED→GATE | default | `target_is_paused_from` | — | RESUMED |
| BLOCKED→RUNNING | default | `unblock_loop`, (dev-лейн свой) | blockers сняты | RESUMED |
| BLOCKED→PLANNING | default | `blocked_origin_matches(PLANNING)`, `unblock_loop` | — | RESUMED |
| BLOCKED→PLANNED | default | `blocked_origin_matches(PLANNED)`, `unblock_loop` | — | RESUMED (parked) |
| *→CANCELLED | default | from ∉ {COMPLETED, CANCELLED} | решение пользователя | CANCELLED |

`*` — wildcard-строка «any (не-терминальный)»; реализация: одна строка с `from:'*'` +
guard-классификатор. Event маппинг строго из закрытого списка этапа 1; событие «с
бампом gate_rounds» (RUNNING→GATE) делает apply-state `--bump budget.gate_rounds_used`.

## 4. Guard'ы, не кодируемые (evidence-политика)

Не каждый guard §2/§4 вычислим из state/log; для внешних фактов — обязательный
evidence-аргумент, машина ничего не «предполагает»:

| Факт (док-формулировка) | Потребитель-строки | Передача |
|---|---|---|
| Вердикт Reviewer (pass/rework/blocked) на файле | REVIEW→* | `--evidence tasks/<ID>/reviewer-rN.md` |
| Кодер-отчёт done/failed/blocked | RUNNING→REVIEW/REWORK/BLOCKED | `--evidence coder-rN.md` (классификация статуса — в `--detail`, проверка содержимого — этап 4) |
| Тесты зелёные/красные на staged state | INTEGRATION→* | `--evidence <факт-файл>` (integration.md/qa-вывод) |
| Merge прошёл / конфликт unresolved | INTEGRATION→* | `--evidence <факт-файл>` |
| Интеграционном ревью pass/fail; коммит создан | INTEGRATED→* | `--evidence <факт-файл|event:<id>>` (коммит — этап 6) |
| Planner-триаж (scope определён / PLAN вне полномочий) | INTEGRATION/BLOCKED-строки | `--evidence <факт-файл>` + `--detail` |
| Approval получен (для цикловых строк, где событие не в log легаси) | READY→PLANNING | `--evidence event:<id>` |
| План создан / PLAN_READY отправлен / артефакты закоммичены | PLANNING→RUNNING | `--evidence <path|event-ref>` |
| Gate-вердикты pass на файлах | GATE→COMPLETED | `--evidence gate/qa-rN.md --evidence gate/reviewer-rN.md` |
| Стоп-протокол исполнен / git-чистота перед pause/resume | PAUSED/RESUMED-строки | `--evidence <path>` |

Политика:

- Формат: `--evidence <путь>` — файл обязан существовать (existence-check, не содержимое:
  валидация полей — этап 4); `--evidence event:<id>` — строка id обязана быть в log.md.
- Отсутствие флага у строки с evidence-требованием → 2 `evidence_missing`; несуществующий
  путь → 2 `evidence_not_found`; несуществующий id → 2 `evidence_bad_ref`. Ничего
  не пропускается молча, «по умолчанию success» — запрещено (правило §1.1
  agent-contracts: absence of evidence never means success).
- Каждое evidence попадает в detail события (`evidence=<значение>`) — трсируемость в WAL.
- Machine reason — обязательная часть каждого отказа (policy этапа 1 §2.1): отказ
  guard'а отдаёт полный список `guards_failed[]` + task/from/to; никаких свободных
  строк без reason. Класс `guard_failed` всегда сопровождается машинными причинами
  из §3.3 — единый словарь с этапа 1 (Д3).

## 5. Интеграция с WAL (точные границы транзакций)

Все мутации этапа 2 — spawn `dev-loop-wal.mjs apply-state` (одна транзакция этапа 1:
append строки с `ops=` → temp+rename state → верификация). Прямой записи state.yaml/
log.md/loop-log.md в коде этапа 2 нет ни одной (DoD-проверка grep'ом по `writeFile`,
`appendLine` в новых файлах: только smoke-harness/tmp-фикстуры).

```text
sequence (одна мутация, например RUNNING→REWORK):
  transition (этап 2)
    1. read state + log                       (lib: state-io, journal)      read-only
    2. WAL-проверка state.last == logMax      read-only; иначе 2 incomplete_state
    3. резолюция строки + guard'ы + evidence  read-only; иначе 2
    4. Edit[] вычислены, аргументы собраны    read-only
    5. spawn dev-loop-wal.mjs apply-state …   ТОЧКА НЕВОЗВРАТА (этап 1 §3.1);
       отказ внутри → 3 + маршрут recover     (не перехватывается в этапе 2)
```

- Транзакционные границы: один WAL-вызов = одна мутация (событие+state атомарно). Дву-
  шаговые связки агента (blocker перед transition; PLAN_UPDATED перед follow_up-переходом;
  worktree-add перед launch) — **не атомарны** по своей природе; кра между вызовами
  закрывается существующим механизмом: WAL-предусловие §2.2.2 отказывает в повторной/следую-
  щей мутации до `check`→`recover`, состояние после частичного раунда точно описано в
  state — dispatch-plan пересчитывается. Атомарность «guard-check + мутация» внутри
  вызова есть (шаги 1-4 prelude без записи, §3.1 этапа 1).
- dry-run: `transition`, `dispatch-apply` с `--dry-run` — шаги 1-4 без шага 5; в выходе
  `{"dry_run":true,"would":{"event","edits","detail"}}`. Read-only команды всегда
  безопасны.
- Идемпотентность повторного перехода: строка решается по from=текущий статус; повтор
  завершённого перехода → 2 `bad_from` — «transition уже применён» различим от отказа
  guard'а.
- Очередность связки BLOCKER→TRANSITION: docs предписывают blocker-запись до перехода
  (guard `blocker_recorded`); после краха между ними повтор — TRANSITION отказ,
  агент завершает связку (state показывает blocker без BLOCKED — читается по §7.1).

## 6. Правки канонических доков (атомарно с кодом)

| Файл | Раздел | Суть правки | Кто потребляет |
|---|---|---|---|
| `references/state-machine.md` | §2 (cycle transitions) | Примечание: каждый переход выполняется `dev-loop-op.mjs transition` (guard'ы кодом; запрещённые/вне-таблицные отклоняются кодом 2 с машинной причиной); добавление дефикс-строк: `READY→BLOCKED` (domain-валидация STEP_01.3, pre-launch blocker), `PLANNED→BLOCKED` clauses (gate_exhausted/planning_problem уже отражены), вычислимые vs evidence-guard'ы помечены (kind-колонка: computed/evidence/protocol) | Orchestrator (все переходы), workflows, smoke |
| — | §4 (task transitions) | Тот же kind-колонна + дефикс-строки: `PENDING→BLOCKED`, `READY→BLOCKED` (§7.1 перечисляет их источники — таблица их не имела), `REVIEW→BLOCKED [iteration_limit]` (маршрут STEP_03), clauses `plan_update` для массового переезда (§4-абзац codified). Исправление `READY→RUNNING`: «iteration = 1 on first entry, preserved on re-entry (§5.1, §5.2); infra_retries = 0» (коллизия с §5.2 снята) | все task-переходы, STEP_02/03/05 |
| — | §5 (counters) | Примечание к 5.2: cap=2 — enforced в guard `infra_lt_cap`; к 5.4: после max — переход в BLOCKED строками `iteration_ge_max`; 5.1: re-entry READY→RUNNING iteration сохраняет (ссылка на исправление §4) | STEP_02.4, resume |
| — | §6 (Strategy Reset) | Фиксация механики: факт Reset фиксируется Orchestrator'ом через `apply-state` (append в `resets[]`); guard `reset_performed` требует записи при iteration ∈ {5,10} | STEP_03, Planner |
| — | §7.1/§7.3 (BLOCKED) | Примечание: BLOCKED-переходы требуют `blocker_recorded` (запись в state до перехода; event BLOCKER_REPORTED этапа 1); возвращение only-EXTERNAL — guard `last_blocker_external`+`unblock_recorded` | STEP_06, resume |
| `workflows/dev-loop.md` | STEP_01 | Шаги 1-3 (deps, слоты/areas, домен-валидация) выполняются `dev-loop-op.mjs dispatch-plan`; применение — `dispatch-apply promote/launch`; остаются за Orchestrator'ом: worktree-add (`dev-loop-fs.mjs`), запуск сессии, dispatch.json, watchdog старт (шаг 4). Check-строка дополнена: dispatch-план пересчитан после краха раунда | Orchestrator |
| — | STEP_02 | Пункт 1-4: решение infra-retry через `retry-check` (+`pending-restart` protocol §4b этапа 1 сохранён), мутация перехода — `transition` (event INFRA_RETRY); маршруты done/failed/blocked — через `transition` с evidence | Orchestrator |
| — | STEP_03/STEP_04/STEP_05 | Транзишены вердиктов — `transition` с evidence (reviwer-файлы, GIT_OP-факты); формулировки guard'ов не меняются | Reviewer/Orchestrator |
| — | STEP_07/STEP_10 | LOOP_BLOCKED/возвраты через `transition` (loop-level); STEP_10 guard `gate_rounds_lt_max` кодом | Orchestrator |
| `roles/orchestrator.md` | 4 (Dispatch) | Ответственность формулируется через команды: расчёт раунда — dispatch-plan; применение — dispatch-apply; слоты/areas/домен — guard'ы кода | Orchestrator |
| — | 11 (домен-валидация) | Проверка присутствия/валидности домена — в dispatch-plan (guard `domain_valid`); маршрут BLOCKED(EXTERNAL) — transition | Orchestrator |
| — | Authority | Дополнение: «Reject a transition with an unsatisfied guard» — реализуется кодом; отказ команды = blocker, обход команд прямой записью state запрещён (ссылка на правило этапа 1) | Orchestrator |
| `commands/exec.md` | Continuation branch (шаг 1 guards) | Guards `precondition_cycles` + `plan_base` равенство HEAD — вычисляются `transition --to RUNNING` (guard'ы `preconditions_completed`, `plan_base_intact`); meta/substantive-классификация остаётся шагом ветки (git-механика этапа 6) | Orchestrator |
| — | Шаг 1 (лейны) | Лейн-инвариант дублируется guard'ами `dev_lane_free`/`planning_lane_free` в цикловых переходах; шаг 1 команды сохраняет resolve/reject-логику (списки/уведомления EXEC_REJECTED — вне guard'ов) | Orchestrator |
| `commands/resume.md` | Шаги 2-3 | Target-резолюция (incl. origin BLOCKED восстанавливается из log) — `dev-loop-op.mjs resume-target`; precondition-фильтр блокеров — read-only отчёт команды; reject-решение — за resume | Orchestrator |
| `references/state-schema.md` | §5 (Write protocol) | Шаг 4 таблицы: «guard проверяется и переход применяется командой `dev-loop-op.mjs transition` (внутренне — один `apply-state` шагов 5-7 этапа 1)»; связка-последовательности (blocker→transition) документированы | Orchestrator, recovery |

Мастер-план: обновление статуса этапа в §5a по факту приёмки; переименование
`dispatch-commit` → `dispatch-apply` — в составе той же статус-строки (§2.7 плана).

## 7. Smoke (`node scripts/dev-loop-op.smoke.mjs`)

Фикстуры — tmp через `smoke-harness.tmpFixture()`; CLI-вызовы — `cli(args)`; каждый
мутирующий кейс прогоняет настоящий `apply-state` этапа 1 (spawn на tmp; реальный WAL-
контракт, не мок). Детерминизм: форматы/структура JSON, точные reason; штампы —
regex-форматы.

| # | Сценарий | Источник | Ожидание |
|---|---|---|---|
| 1 | Таблица переходов целиком (task): все строки §3.2: happy-переход каждой строки/clause на минимальной фикстуре (state+log+task.md+evidence-файлы) | state-machine §4 | exit 0; event/edits/event_id соответствуют строке; state-статус изменён |
| 2 | Таблица целиком (loop): все строки §3.4 (fixture с index.md, блокерами, gate-файлами) | §2 | аналогично |
| 3 | Forbidden/unknown: полный перебор forbidden-пар (DONE→*, task BLOCKED→RUNNING, COMPLETED/CANCELLED→*, PLANNED→PAUSED) + пара вне таблицы + from-mismatch | §4 forbidden | 2 `forbidden_transition`/`unknown_transition`/`bad_from`; ничего не записано (mtime неизменны) |
| 4 | Guard-отказы по одному в каждой формуле §3.3: deps (неполный DONE; отсутствующий id; цикл), slot_full (max_parallel=2, RUNNING=2), areas_conflict, domain_invalid/missing (task.md без секции; `dev-loop/mystery`), iteration_max (iteration=15), infra_cap_exhausted (infra_retries=2), reset_required (iteration=5 и =10 без resets[]), blocker_missing/terminal, unblock_missing/last_blocker не-EXTERNAL (BLOCKED→READY по PLAN), precondition_incomplete, plan_base_drift, plan_unfixed, target_mismatch, origin_undecidable, dev_lane_busy/planning_lane_busy | §2/§4/§5/§6 | 2 `guard_failed` + `guards_failed[]` с точной причиною; multi-отказ (несколько guard'ов сразу) отдаёт полный список |
| 5 | Reset-триггер e2e: iteration=5, reset-r5.md есть, resets[]=['5'] → REVIEW→REWORK ок; без записи в resets[] → отказ; тоже на 10; iteration=11 → reset не требуется | §6 | guard по формуле |
| 6 | Infra-retry cap e2e: retry-check 0/1/2 → allowed/false; transition RUNNING→RUNNING при 2 → 2; после exhaustion transition→BLOCKED(EXTERNAL) с blocker_recorded → ок | §5.2 | решение/маршрут |
| 7 | deps-граф с циклом: T3↔T4 (взаимные deps) + self-dep T5 → dispatch-plan: оба в rejected `dep_cycle`, продвижений нет; после дефима plan (deps сняты) → продвижения появляются | STEP_01.1 | детект + разблокировка |
| 8 | Слоты/areas: max_parallel=1, одна RUNNING; candidate areas `[src/auth]` пересекает `[src/auth]` → conflict; disjoint → candidate; жадный выбор (два кандидата, один слот → первый, второй rejected `slot_full`) | STEP_01.2 | как в §2.3 output |
| 9 | dispatch-полный цикл: promote (PENDING→READY ×2) → launch (READY→RUNNING c branch/worktree, iteration/session) повторный launch той же задачи → 2 `bad_from`; dry-run обоих — без записи | STEP_01 | идемпотентность, dry-run |
| 10 | resume-target по всем источникам BLOCKED: log с RUNNING→BLOCKED / PLANNING→BLOCKED / PLANNED→BLOCKED → target RUNNING/PLANNING/PLANNED; PAUSED paused_from=RUNNING/GATE; активные blockers → preconditions_ok:false; log без записей → 2 `origin_undecidable` | resume.md, §2 | по §2.6 |
| 11 | Evidence-политика: каждое evidence-требование строки: без флага → 2 `evidence_missing`; несуществующий путь → `evidence_not_found`; `event:<id>` несуществующий → `evidence_bad_ref`; существующие — ok; evidence попал в detail события | §4 | политика enforced |
| 12 | WAL-интеграция: успешный transition → log-строка с событием и суффиксом `ops=` содержит edit set; state.last+1; предусловие: state.last отстаёт от logMax (fixture с pending-событием) → все мутации 2 `incomplete_state` | этап 1 §3.1/§3.4 | контракт соблюдён |
| 13 | Lane-guard: fixture с двумя .execution-циклами: второй PLANNED→RUNNING при RUNNING первого → 2 `dev_lane_busy`; parking-цикл (PLANNED) — не блокирует; BLOCKED-dev держит лейн | §1a | по §3.3 |
| 14 | arg-surface: неизвестная команда/флаг → 2; bad_id (`--task bad/id`, `--plan P1`); `T1`/`T_1` легальны; `--to` вне статусов; `--level` мусор; `--detail` с `\n` → 4 `bad_value` (ОВ-В4); `--branch` вне шаблона → guard `branch_template` | шаг 1 плана | полный отказ-набор |
| 15 | Регресс: `lib/state-io.smoke.mjs`, `lib/journal.smoke.mjs`, `dev-loop-wal.smoke.mjs`, `dev-loop-fs.smoke.mjs`, `watchdog.smoke.mjs` — зелёные; diff `scripts/` — только новые файлы этапа 2 | этап 0-1 DoD | exit 0 |

## 8. DoD

1. `node scripts/dev-loop-op.smoke.mjs` — exit 0, 0 failures; отчёт перечисляет фикстуры
   §7 (1-15), включая полный перебор таблиц переходов, forbidden и каждой guard-формулы.
2. Регресс зелёный непочатый: смоуки этапов 0-1, `dev-loop-fs.smoke.mjs`,
   `watchdog.smoke.mjs`; lib-модули этапов 0-1 не изменены; diff `scripts/` — три новых
   файла (`dev-loop-op.mjs`, `lib/transitions.mjs`, `lib/guards.mjs`) + smoke.
3. Каждая строка §2/§4 state-machine закодирована в `lib/transitions.mjs` (данные),
   smoke-фикстуры 1-2 покрывают каждую строку/clause; запрещённые/вне-таблицные —
   код 2 с машинной причиной (фикстуры 3); код зеркалит текст §4 после ДОК-дефиксов
   (§6 плана), а не «улучшает» его молча.
4. Все вычислимые guard'ы §3.3 реализованы формулами; smoke 4 включает отказ по каждой.
5. Evidence-политика §4 работает: evidence-требование каждой строки enforced `evidence_missing`;
   ни один факт не предполагается (фикстура 11). Content-валидация отчётов — вне этапа
   (этап 4) — граница зафиксирована в доках.
6. Мутации — только через spawn `dev-loop-wal.mjs`: grep по новым файлам не находит
   прямой записи state/log (кроме tmp-фикстур smoke); интеграция-фикстура 12
   подтверждает событие с `ops=` и бамп счётчиков реальной транзакцией этапа 1.
7. dispatch-plan/dispatch-apply/retry-check/resume-target покрывают STEP_01/STEP_02.4/
   resume: фикстуры 6-10; dry-run и идемпотентность повторного раунда (фикстура 9).
8. Коды выхода 0/2/3/4 по Д3; одна JSON-строка stdout во всех случаях; каждый отказ
   несёт машинный reason (+`guards_failed[]` у guard-отказов).
9. node stdlib only (импорты `node:*`); git-вызов один (`rev-parse`) — по прецеденту
   dev-loop-fs; штампов в этапе 2 нет (получает от apply-state этапа 1).
10. Док-правки §6 плана применены все атомарно; cross-check: §4 state-machine
    (после дефиксов) и `lib/transitions.mjs`) строки совпадают 1:1 (фикстура 1-2
    фактически и есть проверка); grep не находит в доках указаний вычислять слоты/areas/deps
    вручную вне dispatch-plan.
11. Master §5a обновлён по факту приёмки (статус + слово dispatch-apply).

## 9. Риски и открытые вопросы

**Риски**

- **Р1. Таблица в коде ↔ текст §2/§4 расходятся** (правки дока — единственная защита).
  Гашение: фикстуры 1-2 перечисляют каждую строку; правки доков атомарны (Д4);
  дефиксы минимальны и перечислены явно (§6).
- **Р2. Partial-раунд dispatch-apply при крахе между spawn'ами** — state показывает
  промежуточное; гашение: идемпотентность (`bad_from`), пересчёт dispatch-plan,
  WAL-предусловие не даёт продолжить при незакрытой мутации (этап 1).
- **Р3. Двойной учёт лейнов** (шаг 1 команд + guard в transition) — расхождение
  формулировок. Гашение: дока-правка фиксирует: guard — инвариант на переходе,
  шаг 1 команды — resolve/reject-логика с уведомлениями (EXEC_REJECTED — вне этапа).
- **Р4. Спавн apply-state на Windows** (аргументы с пробелами/кавычками) — гашение:
  spawnSync с args-массивом (без shell), покрыто фикстурой 12; прецедент этапа 1
  (utc-now, dev-loop-fs).
- **Р5. task.md-парсинг (домен-атрибут)** — markdown-раздел regex'ом; дрейф формата
  task.md ломает dispatch. Гашение: закрытая секция контракта §3 agent-contracts; отказ
  `domain_missing` — безопасен (не запуск, а BLOCKED-маршрут — текущая семантика STEP_01.3);
  содержимое не валидируем (этап 4).
- **Р6. `resume-target` реконструкция origin из log** — легаси-журналы без TRANSITION-деталей
  `X→BLOCKED` дают `origin_undecidable` (ожидаемо: решение агентом, не дефект).
- **Р7. Поверхность CLI растёт** — этап 4 добавит `report-check` в тот же файл.
  Гашение: guard/таблица вынесены в lib; CLI-слой тонкий; 1000-строчный триггер разбитки
  (backend-специализация) отслеживается.

**Открытые вопросы (решение с ревью; default указан; ОВ-В1..В4 этапа 1 учтены §5/§9)**

- **ОВ-В1 (этап 1, продолжение).** Advisory lock мутаций: этап 2 ничего не меняет —
  multi-раунды dispatch-apply остаются последовательностью транзакций этапа 1; возврат
  к вопросу при первом доказанном случае параллельной записи.
- **ОВ-В2 (этап 1).** `unknown_event`/`ts_non_canonical` в log остаются warning'ами на
  чтение — этап 2 не усиливает (аллокация id от logMax не зависит от флагов).
- **ОВ-В3 (этап 1).** index.md строки с >5 полями: lane-guard разбирает первые 5 полей,
  лишнее игнорирует (только чтение; запись — вне этапа).
- **ОВ-В4 (этап 1).** `--detail` с `\n` в `transition` → отказ `bad_value` (default
  этапа 1; единообразие).
- **ОВ-В5.** Закрытый список доменов dispatch: {backend, frontend} (как в orchestrator 11 /
  agent-contracts 13.7) или {backend, frontend, ai} (role-routing допускает ai)?
  Default: {backend, frontend} — doc-faithful; расширение = правка дока + список в коде.
- **ОВ-В6.** Reconstruct origin BLOCKED из log (default) vs поле `blocked_from` в
  state.yaml (дефи схема, back-compat чтение). Default: log-факты, поле не добавляем.
- **ОВ-В7.** infra-retry cap 2: константа кода (default) vs ключ `dev-loop/config.yaml`
  (cap стал настройкой)? Default: константа — §5.2 фиксирует cap, изменяемость
  означает дефик §5.2.
- **ОВ-В8.** Формы мутации infra-retry: единый вход `transition` (`RUNNING→RUNNING`,
  event INFRA_RETRY; default) vs отдельная команда `retry-apply`. Default: единый.
- **ОВ-В9.** База сравнения areas: только RUNNING (literal STEP_01.2; default) vs
  все активные с worktree (REVIEW/INTEGRATION...) — расширение = дефик формулы в доке.
- **ОВ-В10.** Запись `resets[]` через apply-state (inline-list edit): подтвердить
  грамматику `--set tasks[id=T].resets=[5]` этапа 1 (JSON-array value); при отказе —
  механика append в inline-список добавляется в этап 1 правкой (не в этапе 2).
- **ОВ-В11 (вне этапа).** Синк деплой-копии `.agents` (мастер-риск 5) — до приёмки.

## 10. Порядок реализации

Каждый шаг — зелёный поднабор смоука (верификация не откладывается).

1. **Каркас CLI** `dev-loop-op.mjs` (parseArgs/dispatch/exitCodeOf/assertId, общий
   prelude чтения state+log+WAL-предусловие). Вердификация: фикстура 14 (arg-surface)
   зелёная.
2. **`lib/guards.mjs`**: предикаты §3.3 + deps-граф (продвижения, DFS-циклы) + areas/слоты.
   Вердификация: unit-level фикстуры 4 (по каждой формуле), 7, 8.
3. **`lib/transitions.mjs` (task-таблица) + `transition`**: резолюция строк/clause,
   forbidden/unknown, evidence-проверка, Edit[] + spawn apply-state, dry-run.
   Вердификация: фикстуры 1, 3, 11, 12, 15 (регресс этапа 1).
4. **Loop-таблица**: строки §3.4 + lane-guard'ы (index.md-чтение) + план_base/предусловия.
   Вердификация: фикстуры 2, 3, 13.
5. **`dispatch-plan`**: promotions/candidates/rejected/route; домен-разбор task.md.
   Вердификация: фикстуры 7, 8 + полный выход-формат.
6. **`dispatch-apply`** (promote/launch + идемпотентность + iteration/session-формулы).
   Вердификация: фикстура 9.
7. **`retry-check`, `resume-target`**: cap-превью; origin-резолюция из log.
   Вердификация: фикстуры 6, 10.
8. **Полный смоук + регресс** (все 15 групп + прогон смоуков этапов 0-1, dev-loop-fs,
   watchdog); осмотр diff'а (только новые файлы).
9. **Док-правки §6** тем же коммитом; перекрёстная проверка (тексты §2/§4 ↔ таблицы кода
   1:1; вызовы команд в workflows/roles/commands).
10. **Отчёт и передача на приёмку**: фикстуры, решения по ОВ (В5-В11; статусы В1-В4),
    diff-обзор, обновление master §5a (статус).

## 12. Финальные решения open-questions 2026-12-11 (приоритет над §2–§9)

Источник: `docs/plans/dev-loop-scripts-open-questions.md`, решения 7, 10, 11, 12, 16
и раздел «Правки, которые эти решения вносят в планы/доки». Где текст §2–§9
противоречит этому разделу — действует §12.

### 12.1 Executor specialization удалён

- Никакой `domain_valid`-guard, чтения `## Executor specialization` из `task.md`
  и домен-валидации в `dispatch-plan`/`dispatch-apply`.
- Поле `agent` в state остаётся launch-данными; домен/специализация резолвятся
  сессией по role-routing, не Loop.
- Из док-правок §6 удалить пункты про orchestrator 11 / agent-contracts 13.7 /
  task.md / STEP_01 domain-валидацию. В §3.3 guard `domain_valid` не реализуется;
  в §7 фикстуре 4 кейсы `domain_invalid`/`domain_missing` снимаются.
- ОВ-В5 закрыт: список доменов не нужен.

### 12.2 blocked_from

- `state-schema` §3: новое поле `blocked_from: null`
  (enum `RUNNING|GATE|PLANNING|PLANNED|null`).
- Переход в `BLOCKED` атомарно (в том же `apply-state`) пишет `blocked_from` =
  from-статус.
- Выход из `BLOCKED` очищает `blocked_from` (`set-null`).
- `resume-target`: primary — `blocked_from`; fallback — реконструкция из log
  (последнее `<STATUS>→BLOCKED`); расхождение field vs log → recovery-маршрут
  (`blocked_from_mismatch`), не молчаливый выбор.
- Stage 0/1 lib: аддитивно добавить поле в state-дескриптор `state-io` и в
  canonical `state-write`; существующие сигнатуры/поведение не менять; smoke
  этапов 0/1 остаются зелёными. Это осознанное расширение DoD 2 §8: additive
  descriptor changes разрешены, если stage 0/1 smoke зелёные.

### 12.3 max_infra_retries

- `budget.max_infra_retries` (по умолчанию 2) вместо константы 2.
- `retry-check` и guard `infra_lt_cap` читают `budget.max_infra_retries`;
  отсутствие поля в старом state → default 2.
- `state-schema` §3 budget; `config.defaults.yaml` не используется — это state-поле,
  а не project-config.
- Stage 0/1 descriptor `budget` аддитивно дополняется; `state-write` canonical
  пишет default 2; smoke этапов 0/1 зелёные.

### 12.4 Item-id regex

- `--task`/subject — `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$` (`loop` reserved), без точки.
- `--plan` — strict lowercase `assertId`.

### 12.5 Blocker category

- Guard `blocker_recorded` принимает union §10
  (`IMPLEMENTATION|REVIEW|PLAN|EXTERNAL`); ролевые подмножества не сужают валидацию.

### 12.6 Evidence

- Script проверяет только существование `--evidence` (path/event-ref); содержимое —
  `report-check` этапа 4. Это уже §4, подтверждается.

### 12.7 DoD-добавление

- Stage 0/1 smoke зелёные после аддитивных descriptor-правок.
- Smoke §7 дополняется: `blocked_from` set/clear/fallback/mismatch;
  `max_infra_retries` из budget (0/1/2/3); task `T1`; отсутствие domain-guard.

## 13. Приёмка (2026-12-11)

- Статус: approved. `dev-loop-op` smoke 188/188; WAL 131/131; регресс state-io
  150/150, journal 106/106, fs 68/68, watchdog 10/10.
- Независимое ревью: PASS после двух раундов. Закрыты F1–F12: builtin
  `PLANNING→RUNNING`, legacy `blocked_from` fallback, `PAUSED→CANCELLED`,
  doc-вызовы `--plan/--task`, остатки Executor specialization, cap из budget,
  `state-write --from blocked_from`, `REWORK→REWORK`, INIT, smoke assertions,
  dispatch pool order, GATE evidence count.
- §12 решения применены: Executor specialization удалён из Dev Loop, `blocked_from`
  в state-schema, `max_infra_retries` в budget, item-id regex, blocker union.
- Известные MINOR/INFO follow-up: `dispatch-apply` сниппеты без `--plan`;
  `blocked_from_unresolved` не описан в доках; нет smoke на legacy no-origin и
  planning-lane; invalid-enum smoke; `minEvidence` считает дубли путей; reason
  `resumed` у очистки `paused_from` при cancel; `indexRows` fail-closed политика;
  `docs/plans` §3.2 синхронизирован; `commands/exec.md`/`plan.md` status change
  без `transition` — pre-existing. Не блокируют этап 3.
