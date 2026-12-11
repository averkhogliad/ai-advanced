# План этапа 6 — Git-последовательности (расширение dev-loop-fs.mjs)

- status: approved (2026-12-11)
- date: 2026-12-10
- role: senior-developer, specialization: backend
- master-план: `docs/plans/dev-loop-scripts-plan.md` (этап 6 в таблице §5; решения Д1–Д4; риски §7)
- план этапа 0: `docs/plans/dev-loop-scripts-stage-0.md` (lib: `state-io.mjs` — чтение state.yaml, ошибки kind/malformed; smoke-каркас)
- план этапа 1: `docs/plans/dev-loop-scripts-stage-1.md` (`dev-loop-wal.mjs`: append/apply-state — единственный канал записи state.yaml/log.md)
- план этапа 2: `docs/plans/dev-loop-scripts-stage-2.md` (`dev-loop-op.mjs transition` — валидация переходов INTEGRATION/INTEGRATED/DONE, evidence-политика)

---

## 1. Цель и границы

**Цель.** Все фиксированные git-последовательности цикла (создание working branch, интеграция
задачи, коммит planning-артефактов, классификация сдвига plan_base, финализация) выполняются
guard-скриптом: агент передаёт идентификаторы, скрипт проверяет предусловия, исполняет точную
последовательность git-команд и возвращает `git_op`-payload для append'а в WAL. Суждение
(запуск тестов, интеграционное ревью, триаж, PR на платформе) остаётся агенту.

**Входит:**

- Расширение `scripts/dev-loop-fs.mjs` (Д1: единственный этап, где его разрешено расширять):
  8 новых команд + helper-слой (чтение state.yaml через `lib/state-io.mjs`, guards, шаблоны).
- Изменение `scripts/dev-loop-fs.smoke.mjs` (расширение новой секцией на throwaway git-репо).
- Правки канонических доков (§7 плана), атомарно с кодом.

**НЕ входит (якорь на этап):**

- **Разрешение merge-конфликтов** — Integration Agent (agent-contracts §8). Скрипт только
  фиксирует конфликт-факт (exit 3 + список конфликтов) и даёт guarded-очистку конфликтного
  staging'а (`clear-conflict`); сам никогда не разрешает.
- **Выкачивание push** — только в стратегии `pr` (одна команда finalize); никакого другого
  push. Создание PR — платформенный инструментарий проекта, за агентом (§8c).
- **WIP-коммиты кодера** — остаются за ним в task-worktree (§3 git-lifecycle).
- **Запуск тестов / full verification suite** — скрипт не исполняет ни один тест-командой;
  он останавливается после staging (фаза `stage`) и после commit (фаза `commit`), между ними —
  агент (см. §2.8, ОВ-Г6).
- **Переходы статусов** — `dev-loop-op.mjs transition` (этап 2): скрипт статусы задач не пишет.
- **Запись state.yaml/log.md/loop-log.md** — только `dev-loop-wal.mjs` (этап 1); скрипт
  возвращает `git_op`-payload, append выполняет агент (только `plan-base-fix` спавнит
  apply-state сам — мутация plan_base есть WAL-событие).
- **Существующие 11 команд** (behavior, guards, registry, `parseStatePaths`), лимит версии
  шаблона task-ветки (git-lifecycle:122), маркер/registry-семантика (`WORKTREE_RECREATED`
  и прочее) — не трогаются.
- `batch.yaml`, dispatch.json, уведомления — этапы 7/5.

**Принципы (мастер §6, Д3):** node stdlib + git only; идентификаторы, не пути; одна JSON-строка
на stdout; коды выхода — 0/2/3 **сохранены** (таблица §2a не меняется; вопрос о чтении state —
ОВ-Г4); `--dry-run` для всех мутирующих команд; отказ — blocker, не обходить прямой
git-командой.

---

## 2. Новые команды

Общее для всех: `--repo <path>` (cwd по умолчанию; как сейчас — только `git rev-parse
--show-toplevel`), `--plan <id>`, `--dry-run`; `assertId`. Пути к управляемым файлам
скрипт строит сам (`executionDir`), вердикт-файл вычисляется из task+iteration.

Чтение state.yaml: новые команды читают **структурно** через `lib/state-io.mjs`
(`readData('state')`): нужны `integration.{strategy,remote}`, `git_templates.*`,
`plan_base`, `planning_ref`, `working_branch`, `base_branch`, `tasks[].{title,branch,
iteration,status}`, `budget.gate_rounds_used`. Отображение ошибок lib → коды скрипта:
`ScriptError('malformed')` → `refuse('state_malformed')` (код 2, ничего не изменено,
машинный reason в detail); `refused` lib (`no_state`) → `refuse('no_state')`; fs-сбои →
throw (код 3). Существующие команды продолжают читать через `parseStatePaths` (не тронуты).
Строгость нового чтения выше легаси-толерантности `parseStatePaths` — отказ безопасен.

События: **новых WAL-событий нет**. Все git-операции — `GIT_OP` (subject: `loop` для
branch/finalize/plan-artifacts; task-id для интеграционных), сдвиг plan_base —
`PLAN_BASE_SHIFT` (subject `loop`), через закрытые списки этапа 1. `git_op`-payload:

```json
{ "event": "GIT_OP", "subject": "T1",
  "detail": "…verdict_ref=tasks/T1/reviewer-r2.md; files=4" }
```

**Расширение refusal-семантики:** отказы новых git-команд (код 2), произошедшие после
загрузки контекста цикла, включают в JSON тот же `git_op`-payload (detail = машинная
причина) — git-lifecycle §4 требует `GIT_OP`-событие с причиной и на отказе предусловий;
агент аппендит его через `dev-loop-wal.mjs append --journal log`. Аргументные отказы
(`unknown_argument`, `bad_id`…) — без payload. Это док-правка §2a (в §7).

### 2.1 `branch-create` — создание/подхват working branch

```text
node dev-loop-fs.mjs branch-create --repo <p> --plan <id> [--dry-run]
```

Предусловия (guards, все до первой мутации): state читается; `working_branch` из state.yaml
проходит `git check-ref-format`; текущий checkout — главный (не task-worktree:
`--git-common-dir` == `--git-dir`); в чекауте нет незакоммиченных изменений
(`status --porcelain`, untracked под `.execution/` толерируются и репортятся как
`known_untracked`).

```text
git rev-parse --verify refs/heads/<working_branch>
├─ существует → git checkout <working_branch>          # идемпотентный re-exec; created:false
└─ нет        → git checkout -b <working_branch> <base_branch>   # от HEAD base
git rev-parse HEAD                                      # hash в событии
```

Событие: `git_op` {subject loop, `working branch created: exec/p1 at <hash> (from <base>)`}
или `working branch already exists; checked out`. Отказы: `no_state`/`state_malformed` (2),
`bad_branch_name` (2), `not_main_checkout` (2), `dirty_checkout` (2), git-сбой (3).

### 2.2 `integration-check` — read-only предпроверка интеграции

```text
node dev-loop-fs.mjs integration-check --repo <p> --plan <id> --task <id> [--iteration <n>]
```

`--iteration` по умолчанию — `tasks[].iteration` из state (номер попытки = rN).

Проверки (§4 preconditions), все read-only:

1. HEAD текущего checkout == `working_branch` → иначе `refuse('wrong_branch')` (2).
2. `git diff --cached --name-only` пуст → иначе `refuse('staging_not_empty')` (2).
3. `git status --porcelain=v1 -z`: разрешены только записи под `**/.execution/**`
   (runtime-каталог цикла; репортятся как `known_untracked` с числом). Любая иная запись —
   `refuse('tree_not_clean')` (2) со списком (§7 §2, «не смешивать»).
4. Вердикт-файл `<execution_dir>/tasks/<task>/reviewer-r<it>.md`: существует; содержит строку
   `verdict: pass` (минимальный локальный grep — решение в §3.2). Отказы:
   `verdict_missing` (2), `verdict_not_pass` (2).

Выход (exit 0): `{"verdict_ref":"tasks/T1/reviewer-r2.md","verdict_file":"<abs>",
"verdict":"pass","known_untracked":7}`. При отказе — `git_op`-payload с причиной (§2).

### 2.3 `integration-merge` — staged squash-merge + фиксация конфликта-факта

```text
node dev-loop-fs.mjs integration-merge --repo <p> --plan <id> --task <id>
                              [--op merge|clear-conflict]   # default merge
```

`--op merge` (default). Предусловия: полная preflight-проверка 2.2 + guard статуса задачи
`tasks[].status == 'INTEGRATION'` (`task_not_in_integration`, 2) + существование ветки
`tasks[].branch` (`no_branch`, 2).

```text
git merge --squash refs/heads/<task-branch>            # в главном checkout, cwd=repo
├─ конфликт: exit 3; JSON: conflicts[] = git diff --cached --name-only --diff-filter=U,
│   git_op detail: "squash-merge conflict: <files>; verdict_ref=…"; staging НЕ тронут (§4.2)
├─ чисто: staged; git diff --cached --name-only непуст
│   └─ пусто (нет различий) → refuse('nothing_staged', 2) — процесс-дефект маршрута
└─ сбой git → 3 merge_failed
```

Событие (успех): `git_op` {subject task, `squash-merge staged: <task-branch> → <working>;
files=<N>; verdict_ref=…`}.

`--op clear-conflict` — закрытие механической дыры §4.2 («after resolved — repeat the
squash-merge»): после конфликтного squash-merge staging содержит unmerged-записи (UU), а
worktree — конфликт-маркеры; существующий `reset-staged` обязан отказать (`not_only_staged`,
x/y-разбор уже так работает), а прямые git-команды агенту запрещены. Команда:

```text
guards: в staging есть unmerged (git diff --cached --name-only --diff-filter=U непуст);
        dirty-набор worktree ⊆ staged-набор (иначе refuse('foreign_dirty', 2));
1. git restore --source=HEAD --staged --worktree -- <paths>   # батчами по 50, как reset-staged
git_op: "squash conflict staging cleared: <N> path(s)"
```

Отказы: `no_conflict_state` (2) — нет конфликтного staging; агент вызывает её ровно между
конфликт-фактом и повторным merge. Финализационные конфликты (§8) этой командой
не закрываются — там `--phase abort`/escalation к пользователю/Integration Agent.

### 2.4 `integration-commit` — коммит по шаблону + нормативный body

```text
node dev-loop-fs.mjs integration-commit --repo <p> --plan <id> --task <id> [--iteration <n>]
```

Предусловия: HEAD == `working_branch`; `tasks[].status == 'INTEGRATED'`
(`task_not_integrated`, 2); staging непуст (`staging_empty`, 2) и без unmerged-записей
(`conflict_state`, 2); вердикт-файл снова прочитан и `verdict: pass` (GIT_OP несёт тот же
`verdict_ref`, что staging — §4/шаг 7); шаблон `git_templates.integration_subject`
рендерится по `{{task-id}}`, `{{title}}` (неизвестный плейсхолдер → `unknown_placeholder`,
2; отсутствие title → `no_title`, 2).

```text
git commit -m <subject> -m <normative_body>            # тело — §4 плана
git rev-parse HEAD                                     # hash
```

Событие: `git_op` {subject task, `commit <short> in <working>; verdict_ref=…`}; JSON
дополнительно: `{"commit":"<full>","short":"<short>","subject":…,"verdict_ref":…}`.
Отказы: git-сбой коммита → 3.

### 2.5 `plan-artifacts-commit` — коммит planning-артефактов на base (§7a)

```text
node dev-loop-fs.mjs plan-artifacts-commit --repo <p> --plan <id>
        [--artifact <repo-relative-path>]...           # повторяемый
```

Предусловия: HEAD == `base_branch` (`wrong_branch`, 2); staging пуст (`staging_not_empty`);
tree clean (как §2.2 п.3). Каждая `--artifact`: относительный путь от корня репо, без `..`,
под meta-roots (allowlist; решение по составу allowlist — §3.3); путь под `.execution/**`
запрещён (`execution_path_forbidden`, 2 — §7a п.4: `.execution/` никогда не коммитится).
Если `--artifact` не передан и `planning_ref == null` → exit 0 `{"committed":false,
"reason":"no_artifact_ref"}` (легальный исход §7a п.2, не refusal).

```text
git add -- <p1> ... <pN>                # строго per-path, никогда не broad add (§7a п.1)
git check-ignore -q -- <p> → skip[]     # игнорируемый путь пропускается и записывается
если staged пуст (всё skipped/absent) → exit 0 {"committed":false,"skipped":[…]}
git commit -m "[<plan-id>] planning artifacts" -m <normative_body>
```

Нормативные subject/body для planning-артефактов в доках отсутствуют — фиксируются в этом
этапе (док-правка §7a; см. §4.3). Событие: `git_op` {subject loop,
`planning artifacts commit <short> on <base>; paths=…; skipped=…`}; JSON:
`{"commit":…,"staged":[…],"skipped":[…]}`. Отказы: git-add/commit сбои → 3; частично
staged-результат прерванного отказа — не откатывается молча: маршрут «осмотреть + при
необходимости reset-staged» (см. §6).

### 2.6 `plan-base-check` — сверка plan_base + meta-классификация (read-only)

```text
node dev-loop-fs.mjs plan-base-check --repo <p> --plan <id>
```

Предусловия: `plan_base` не null (`no_plan_base`, 2 — фиксация на PLAN_READY вне этапа);
`git rev-parse` plan_base и `refs/heads/<base_branch>` успешны; plan_base — предок base
HEAD (`git merge-base --is-ancestor`, иначе `plan_base_not_ancestor`, 2 — диапазон
неопределим, escalate).

```text
git rev-parse <plan_base> refs/heads/<base_branch>
git diff --name-only <plan_base>..<base_head>
git log --format=%h <plan_base>..<base_head>
```

Классификация диапазона (точные правила — §3.3): все пути ∈ meta-roots → `meta`;
иначе → `substantive` + `offenders[]`. Выход:

```json
{"ok":true,"command":"plan-base-check","plan":"p1",
 "plan_base":"<old>","base_head":"<new>","shifted":true,"commits":3,
 "classification":"meta","paths":["dev-loop/x.md"],"offenders":[]}
```

`shifted:false` при `plan_base == base_head`. Никаких записей (read-only, exit 0).

### 2.7 `plan-base-fix` — re-fix plan_base через WAL этапа 1

```text
node dev-loop-fs.mjs plan-base-fix --repo <p> --plan <id>
        --cause meta-shift|verification-pass [--detail <text>]
```

Guards: `--cause meta-shift` — команда сама пере-считывает классификацию 2.6: должна быть
`meta`, иначе `refuse('substantive_shift', 2)` (обойти верификацию через fix нельзя);
`no_shift` (2), если plan_base уже равен head. `--cause verification-pass` — проходной
(верификация — суждение Planner'а; след в WAL-событии; ОВ-Г9 об evidence).

Мутация — единый spawn (модель этапа 2: мутации state — только через apply-state):

```text
spawn node dev-loop-wal.mjs apply-state --repo <r> --plan <p> --event PLAN_BASE_SHIFT
  --set plan_base=<base_head>
  --detail "cause=<cause>; old=<old>; new=<new>; range=<old>..<new>; <--detail-if-any>"
```

Транзакционность WAL этапа 1 (append → state → верификация); отказы спавна/WAL
(`spawn_failed`, `state_write_failed`…) → 3. Выход: `{"event_id":N,"plan_base":"<new>"}`.
Список `meta/substantive` в detail — из повторного check.

### 2.8 `finalize` — пост-цикловая финализация (§8), стратегия и фазы

```text
node dev-loop-fs.mjs finalize --repo <p> --plan <id> --strategy squash|merge-no-ff|pr|noop
        [--phase stage|reset|abort|commit] [--return-to working|base|current]
```

Общие guards (каждая фаза): `--strategy` == `integration.strategy` из state
(`strategy_mismatch`, 2 — стратегия зафиксирована при создании цикла); `state.status ==
'COMPLETED'` (`status_not_completed`, 2); tree clean (§2.2 п.3); `--return-to` валиден
(`bad_return_to`), default `working` (§8a-7: «выбор фиксируется до финализации и
пишется в каждый GIT_OP»; применяется в фазах commit/reset/abort). `--phase`
не обязателен только для `pr` и `noop`; для squash/merge-no-ff обязателен
(`bad_phase`, 2). Разрешённые фазы: squash → {stage, reset, commit};
merge-no-ff → {stage, abort, commit}.

**`--strategy noop`** (§8d): без `--phase` (иначе 2). Никаких git-операций и событий:
exit 0 `{"noop":true,"detail":"working branch not merged (noop)"}`; агент фиксирует в
index.md (`not merged (noop)`) и уведомлении. Единственный смысл — единая поверхность
вызова для Orchestrator'а (guard'ы статуса/стратегии отрабатывают).

**`--strategy pr`** (§8c): одна неразрывная операция (без фаз):

```text
guards: integration.remote не null (no_remote, 2); HEAD == working_branch (wrong_branch);
        staging пуст; tree clean
1. git ls-remote <remote>                # недостижим → refuse('remote_unreachable', 3)   [doc: EXTERNAL]
2. git push <remote> refs/heads/<working_branch>:refs/heads/<working_branch>
   (единственный разрешённый push §7 rule 6; без --force; non-fast-forward → 3 push_failed,
    escalate — force не подставляется никогда)
git_op: "push <working> → <remote> (<hash>); next: create PR via platform tooling"
```

Создание PR — за агентом (§8c п.3: tooling absent → EXTERNAL blocker); скрипт в JSON
возвращает `next:"create-pr"`; PR-ссылку агент пишет в index.md/уведомление.

**`--strategy squash --phase stage`** (§8a п.1–3):

```text
guards: HEAD ∈ {working_branch, base_branch} (иначе wrong_branch; re-entry после сбоя легален)
1. если HEAD != base → git checkout <base_branch>
2. git merge --squash refs/heads/<working_branch>
   конфликт → exit 3 (conflicts[]; staged НЕ тронут — §8a-3: оставлен пользователю/
   Integration Agent по явному follow-up; автономного решения нет)
3. staged непуст, иначе refuse('nothing_staged', 2)
git_op: "finalization staged (squash): <working> → <base>; files=N; return-to=<r>"
```

**`--strategy squash --phase reset`** (красные тесты, §8a-5):

```text
guards: staging непуст и БЕЗ unmerged (unmerged → refuse('conflict_not_reset_route', 2):
конфликт не маршрут reset — escalate)
1. переиспользуется внутренняя логика существующего cmdResetStaged (restore --staged
   --worktree по staged-путям)
2. apply return-to (checkout целевой ветки)
git_op: "finalization reset: <N> path(s) restored; return-to=<r>"
```

**`--strategy merge-no-ff --phase stage`** (§8b п.1–3): как squash, шаг 2 —

```text
git merge --no-ff --no-commit refs/heads/<working_branch>
конфликт → exit 3 (conflicts[]; staged НЕ тронут; abort только по явному follow-up)
```

**`--strategy merge-no-ff --phase abort`** (§8b-5):

```text
guards: merge в процессе (git rev-parse -q --verify MERGE_HEAD, иначе no_merge_in_progress, 2)
1. git merge --abort                # только в откат начатого merge, не «очистка»
2. apply return-to
git_op: "finalization merge aborted; base at <hash>; return-to=<r>"
```

**`--strategy squash|merge-no-ff --phase commit`** (§8a-6/§8b-6):

```text
guards: HEAD == base_branch; staging непуст и без unmerged; state COMPLETED перечитан
body: шаблон §4.2 плана (plan_version, список task-коммитов
      git log --format="%h %s" <base>..<working>, gate_rounds_used, ссылка .execution)
1. git commit -m <finalization_subject: {{plan-id}}> -m <body>
2. apply return-to: checkout <working_branch> | остаться на base ('base') | ничего ('current')
   сбой checkout → exit 3 c {"committed":true,"checked_out":false} — коммит НЕ откатывается
git_op: "finalization commit <short> on <base> (<strategy>); task commits=N; return-to=<r>"
```

Сводка кодов:

| Команда | 0 | Типовые 2 (refusal) | 3 (failure) |
|---|---|---|---|
| branch-create | создана/подхвачена | `no_state`, `state_malformed`, `bad_branch_name`, `not_main_checkout`, `dirty_checkout` | git-сбой |
| integration-check | отчёт + verdict_ref | `wrong_branch`, `staging_not_empty`, `tree_not_clean`, `verdict_missing`, `verdict_not_pass`, `task_not_found` | fs/read |
| integration-merge merge | staged | preflight 2 + `task_not_in_integration`, `no_branch`, `nothing_staged`, `foreign_dirty` (clear) | `merge_failed` (conflict-факт, staging цел) |
| integration-commit | коммит | `wrong_branch`, `task_not_integrated`, `staging_empty`, `conflict_state`, `verdict_*`, `unknown_placeholder`, `no_title` | commit-сбой |
| plan-artifacts-commit | committed / committed:false | `wrong_branch`, `staging_not_empty`, `tree_not_clean`, `artifact_outside_meta`, `execution_path_forbidden` | add/commit |
| plan-base-check | классификация | `no_plan_base`, `plan_base_not_ancestor` | rev-parse/fs |
| plan-base-fix | PLAN_BASE_SHIFT | `bad_cause`, `substantive_shift`, `no_shift` | `spawn_failed`, WAL-3 (проксируется) |
| finalize | фаза исполнена / noop | `strategy_mismatch`, `status_not_completed`, `bad_phase`, `bad_return_to`, `no_remote`, `no_merge_in_progress`, `conflict_not_reset_route`, `nothing_staged`, preflight | `merge_failed`, `push_failed`, `remote_unreachable`, checkout |

Состав и альтернативы. По сравнению со строкой master §5 состав подтверждён и уточнён:

- **branch-create** — подтверждён (§3.5 master-плана, «создание working branch»).
- **integration-merge** — **добавлен** (в master-строке отсутствовал): merge --squash с
  фиксацией конфликта-факта не может быть частью `integration-check` (read-only по
  определению) и «прятаться» в commit — между ними тесты и ревью. Альтернатива «одна команда
  `integrate` (check+merge+commit с флагами)» отклонена: разрывает read-only проверку
  от мутации и требует ложить тесты/ревью в один вызов.
- **`plan-base-classify` (master) → `plan-base-check` + `plan-base-fix`** — корректировка:
  разделение read-only/мутация повторяет композицию этапа 2 (dispatch-plan/apply) и этапа 1
  (мутация state — только WAL). Одно название смешивало бы два разных контракта (классификация
  без записи; запись PLAN_BASE_SHIFT). Переименование фиксируется в master §5/§5a при
  приёмке (прецедент `dispatch-commit → dispatch-apply` этапа 2).
- **finalize с фазами** — иначе скрипт должен был бы исполнять «verification suite»
  (суждение/проектные команды) между merge и commit; фазы сохраняют точку обязательного
  участия агента и запрет автономного решения.

---

## 3. Верификация внутри команд

### 3.1 staging/tree

- `git diff --cached --name-only -z` — staging (пуст/непуст/список).
- Unmerged-детект: `git diff --cached --name-only --diff-filter=U` (конфликт-факт).
- `git status --porcelain=v1 -z` — тот же парсер, что `cmdResetStaged` (x/y, R/C-пары);
  порог «известные ресурсы»: записи с путём под `<repo>/.execution/**` толерируются
  (runtime-каталог цикла; Loop его никогда не коммитит, §7a-4), всё прочее — отказ со
  списком. Поведение не совпадает с «только ??»: пользовательские модификации/удаления вне
  .execution также блокируют merge — doc-точная формулировка «no uncommitted changes»
  (Readiness-базлайн был чист). Точность правила фиксируется док-правкой §2a (guard 12).

### 3.2 Вердикт-файл: локальный минимальный grep, НЕ матрица этапа 4

**Решение.** `integration-check`/`integration-commit` проверяют: (1) файл существует;
(2) содержит строку, матчящуюся `/^verdict:\s*pass\s*$/m`. Формат матрицы этапа 4
(`report-check`: presence/consistency всех обязательных полей контракта роли) **не
подключается**. Обоснование:

- Документируемая норма (git-lifecycle §4 precondition 2 / workflow STEP_05) — ровно
  «verdict exists on file and reads `verdict: pass`»: минимальный check doc-faithful,
  не добавляет требование.
- Полное presence/consistency выполняется на входе в INTEGRATION (переход REVIEW→INTEGRATION:
  evidence этапа 2 + валидация этапа 4) — интеграционная проверка является вторым,
  детерминированным барьером перед staging, а не единственным.
- Подключение матрицы заставило бы dev-loop-fs зависеть от/спавнить dev-loop-op (валидация —
  чужой слой) или дублировать её таблицу в git-скрипте: дрейф формата между двумя
  копиями хуже, чем известный минимализм.
- Стоимость двойной (минимальной) проверки при merge — ничтожна; провал `verdict_not_pass`
  маршрутизируется как process defect (уже так в доках).

Ограничение фиксируется: содержимое вне строки `verdict: pass` скрипт не валидирует
(`verdict: REWORK` → отказ; `verdict: pass` + битые прочие поля → не ловится здесь).

### 3.3 meta-shift: список meta-путей и конфигурируемость

- Извлечение диапазона: `git diff --name-only <plan_base>..<base_head>` (пути) +
  `git log --format=%h` (для detail). Пусто → `shifted:false`.
- Meta-префиксы (сопоставление по префиксу пути, POSIX-нормализация на Windows):
  (а) константы кода: `.execution/`, `dev-loop/` — по доке exec.md (continuation);
  (б) root'ы planning-артефактов провайдеров: `openspec/` (default; registry —
  providers/index.md; новый провайдер = PR в константу);
  (в) опциональный `git.meta_paths` из config (пункт ниже).
  Состав по умолчанию восстанавливает доку дословно.
- Конфигурируемость: опциональный список `git.meta_paths` в `dev-loop/config.yaml`
  (additive к константам; default — отсутствует/пуст). Правка schema-доки §3a + config.defaults.yaml.
- Нормализация: пути из git — `/`; сравнение — по нормализованному префиксу; пути с префиксом
  кавычек (`"...`) git-экранирования раскрываются `-z`-форматом (используется
  `git diff --name-only -z`).
- Квалификация: каждый path должен попасть хотя бы под один префикс; первый не-попавший
  → classification `substantive`, offenders[] = все не-попавшие. Метка `meta` — только
  когда offenders пуст.

### 3.4 Шаблоны

Рендер: только `{{task-id}}`, `{{iteration}}`, `{{plan-id}}`, `{{title}}`; после подстановки
остаток `{{...}}` → `unknown_placeholder` (2). Пустые значения (`title: null`) → `no_title`.
Ветка/имёна: `git check-ref-format --branch`. Никакой конфигурации шаблонов в скрипте —
только поля state.yaml (`git_templates`), резолвнутые при создании цикла.

---

## 4. Тела коммитов

### 4.1 Интеграционный коммит (§4, шаг 7; subject: `integration_subject`)

```text
task: <task-id>
attempt: r<iteration>
plan: .execution/<plan-id>/plan.md (v<plan_version>)
verdict: pass (tasks/<task-id>/reviewer-r<iteration>.md)
```

Покрывает три пункта доки: ссылка на план, номер попытки, вердикт ревью (передаётся
`verdict_ref`, тот же, что у staging). Формат фиксированный: строки `key: value`;
`plan_version` — из state.

### 4.2 Финализационный коммит (§8; subject: `finalization_subject` = `{{plan-id}}`)

```text
cycle: <plan-id>
plan: .execution/<plan-id>/plan.md (v<plan_version>)
task commits:
  <sha7> <subject>            # одна строка на коммит; git log <base>..<working>
  ...
gate round: <gate_rounds_used> (<max_gate_rounds> max)
details: .execution/<plan-id>/
```

Покрывает пункты доки: план-версия, список task-коммитов working branch, gate round, ссылка
на `.execution`. Для merge-no-ff тело идентично (список = сохранённые per-task коммиты).

### 4.3 Planning-артефакты (new, §7a — сейчас subject/body не фиксированы)

Subject (константа, добавляется в доку §7a нормативно):

```text
[<plan-id>] planning artifacts
```

Body:

```text
cycle: <plan-id>
provider: <planning_provider>
artifact: <planning_ref>
details: .execution/<plan-id>/
```

Body-шаблоны кодируются как данные (одна функция `formatBody(...)`), каждая строка/поле
покрыты smoke (§8).

---

## 5. Композиция с этапами 0–2

### 5.1 Полный цикл интеграции задачи (§4, шаги 1–9)

| Шаг §4 | dev-loop-fs | dev-loop-op (этап 2) | WAL-записи (dev-loop-wal, этап 1) |
|---|---|---|---|
| Preconditions | `integration-check` → отказ 2 → в JSON `git_op` | — | `append GIT_OP` (причина, subject task) |
| 1 staged merge | `integration-merge --op merge` | — | `append GIT_OP` (`staged`, `verdict_ref`, files=N) |
| 2 конфликт | `integration-merge` → 3, conflicts[] | статус INTEGRATION сохраняется; Integration Agent session (агент) | `append GIT_OP` (conflict-факт) |
| 2 повтор | `integration-merge --op clear-conflict` → `--op merge` | — | `append GIT_OP` (cleared) × `append GIT_OP` (staged) |
| 3–4 тесты red | (suite запускает агент) → `reset-staged` *(существующая)* | `transition INTEGRATION→REWORK` (evidence факт-файл тестов) | `TRANSITION` |
| 5 тесты green | — | `transition INTEGRATION→INTEGRATED` (evidence) | `TRANSITION` |
| 6 интеграционное ревью | — (Reviewer-сессия, отчёт в `.execution`) | evidence на INTEGRATED→DONE — на шаге 7 | — |
| 7 ревью pass | `integration-commit` | `transition INTEGRATED→DONE` (evidence `event:<GIT_OP id>` или отчёт) | `append GIT_OP` (commit, `verdict_ref`) + `TRANSITION` |
| 7 ревью fail | `reset-staged` | `transition INTEGRATED→REWORK` | `TRANSITION` |
| 9 DONE-очистка | `worktree-remove` → `branch-delete` | — | 2 × `append GIT_OP` |

Дисциплина: `integration-check` перед `--op merge` на каждый вызов — re-entry после краха
между шагами безопасен (все шаги идемпотентны по предусловиям, конфликт-факт перепроверяется).

### 5.2 План-база (exec continuation, §1 guards; и exec step 9 / plan step 10)

| Точка | Команда | WAL |
|---|---|---|
| guard `plan_base_intact` не выполнился (PLANNED→RUNNING) | `plan-base-check` | — (read-only) |
| classification `meta` | `plan-base-fix --cause meta-shift` | spawn apply-state → `PLAN_BASE_SHIFT` (cause=meta-shift; old/new/range) |
| classification `substantive` | верификация Planner'а (блокирует статус PLANNED) → на pass: `plan-base-fix --cause verification-pass` | `PLAN_BASE_SHIFT` (cause=verification-pass) |
| exec step 9 (новый цикл) — порядок **уточняется**: 9a `plan-artifacts-commit` (пока HEAD==base!) → 9b `branch-create` (от base HEAD, включающего artifact-коммит; `plan_base` = artifact-коммит = base HEAD) → 9c фиксация plan_base | `plan-artifacts-commit`, `branch-create` | `append GIT_OP` (artifacts commit) → apply-state `--set plan_base=<hash>` + `PLAN_READY`/переход — этапы 1/2 |
| plan step 10 | как 9a–9c без `branch-create` (команда plan не создаёт ветку) | то же |

Уточнение порядка step 9 (артефакты до branch-create) — причина: `plan-artifacts-commit`
требует HEAD == base_branch; если branch-create первым переключит checkout, commit "on base"
потребует лишнего чекаута туда-обратно. Док-правка exec.md (§7). На PLANNED-продолжении
артефактов не бывает (планирование уже было) — там только `plan-base-check`/`fix`.

---

## 6. Безопасность

Соответствие §7 (safety rules) → поведение кода:

| Правило §7 | Механика этапа 6 |
|---|---|
| 1 user changes не трогать | tree-clean guard не даёт staging/merge при «чужих» записях; скрипт никогда не stash/add/commit пользовательские пути; artifact-пути только per-path `git add --` |
| 2 запрет rewrite на working branch | ни одна команда не вызывает `commit --amend`/`rebase`/`reset --hard`; набор argv закрыт и перечислен в §2; проверяется smoke-ассертами на запрещённые команды (grep-фикстура по коду) |
| 3 rebase — только Integration Agent на task-worktree | не входит; конфликт-резолюция вне скрипта |
| 4 удаление только через guard script | новые команды ничего не удаляют (worktree/branch — существующие) |
| 5 GIT_OP: что/на чём/результат; verdict_ref для staging+commit | payload каждого исхода, включая refusal после загрузки контекста; `verdict_ref=…` токен в detail — док-правка §4 |
| 6 push только pr-финализации | единственный push — `finalize --strategy pr` (один refspec, без --force, reachable-first); во всех прочих командах push недостижим по построению |
| 7 чужие изменения не в task-коммит | staging-ограничения: merge берёт diff task-бранча; artifact-коммит только перечисленные пути |
| 8 конфиденциальные/разрушительные команды запрещены | `git clean`, `reset --hard`, `worktree remove --force`, «deletion outside» — отсутствуют; clear-conflict/abort — точечно `restore --staged --worktree` / `merge --abort` по guarded списку путей/состояния |
| 9 восстановление после out-of-bound удаления | не входит (вне скрипта) |

**Откаты по отказам (что откатывать, что нет):**

- Отказы-предусловия (2): ничего не изменено — откат не нужен; точка невозврата не начата.
- Конфликт в merge (exit 3): staging и конфликт-маркеры **сохраняются** (док: fact-запись,
  состояние «untouched for the user» / повторное слияние после resolution). Никакого
  авто-аборта: для squash — нет MERGE_HEAD, чистка отдельной guarded-командой
  (`clear-conflict`); для merge-no-ff (финализация) — `--phase abort` только по явному
  follow-up пользователя/Integration Agent (§8b-3).
- Интеграционный/финализационный/артефактный коммит сделан, затем отказ checkout (return-to):
  коммит **не откатывается** (append-only; правило §8 closing 2 — working branch не
  переписывается); `checked_out:false` в JSON, маршрут — осмотреть и повторить checkout.
- Commit не удался (например, hook): staging сохраняется, exit 3; агент осматривает
  `detail`; авто-повтора нет.
- plan-artifacts-commit: отказ после частичного add — staged артефакты остаются; агент
  решает (осмотреть; при необходимости существующий `reset-staged` — легален, staged
  пути возвращаются к HEAD), скрипт не откатывает молча.
- `plan-base-fix`: транзакция WAL этапа 1 (append → state → verify); обрыв закрывает
  `recover` того же этапа.
- push не удался: локальное состояние не тронут; повторный вызов легален; force не
  предлагается и не ставится.
- Возврат-ветка после отказа: применяются только `--return-to` (commit/reset/abort);
  конфликтное состояние чекаута (после отказов 3) остаётся как есть — осмотр обязателен.

---

## 7. Правки канонических доков (атомарно с кодом)

| Файл | Раздел | Суть правки | Потребители |
|---|---|---|---|
| git-lifecycle.md | §1 | создание working branch = `branch-create` (главный checkout, от base HEAD; идемпотентный re-run); формулировки таблицы §1 не меняются | exec step 9, plan (не создаёт) |
| — | §2a | список команд (+8, включая `finalize` с фазами); новые guards 11–17: 11 «git-команды действуют только на ветки, названные в state.yaml, и только в главном checkout», 12 staging/tree-clean (точное правило «известных ресурсов»: untracked/любые записи под `.execution/**` толерируются), 13 verdict-file, 14 merge-state (MERGE_HEAD для abort; unmerged для clear-conflict), 15 meta-root allowlist для artifact-путей, 16 strategy/remote-соответствие, 17 ref-format; refusal-JSON содержит `git_op`-payload (§4/§8 отказы); таблица кодов 0/2/3 — без изменений (решение ОВ-Г4) | Orchestrator, smoke, workflow |
| — | §4 | шаги 1/7 привязаны к `integration-merge`/`integration-commit`; конфликт-механика (conflicts[] в JSON, `clear-conflict`, reset-staged для red) — ссылка на §2a; `verdict_ref` фиксирован как токен `verdict_ref=<путь>` в detail GIT_OP; normative body §4.7 — шаблон §4.1 плана | Orchestrator, Integration Agent |
| — | §7a | механика = `plan-artifacts-commit` (paths флаги, per-path add, skip-запись, `.execution` запрещён); нормативный subject `[<plan-id>] planning artifacts` + body §4.3 плана (new, сейчас отсутствует); `committed:false` — легальный исход | exec step 9, plan step 10 |
| — | §8 | каждая стратегия привязана к фазам `finalize` (таблица фаз); тела — §4.2 плана; 8b: `--phase abort` только по follow-up; 8c: push = единственная скриптовая часть, PR-создание и index-запись PR-reference — агент; 8d: `finalize --strategy noop` = guard+marker-выход; closing: GIT_OP на каждой фазе (включая reset/abort) с `return-to` | Orchestrator (STEP_09), batch (нет noop) |
| state-schema.md | §3a (+config.defaults.yaml `git:`) | ключ `git.meta_paths` (list, default пуст/absent) — дополнительные meta-префиксы plan-base-check/artifact-allowlist; `.execution/` — всегда classification-only, никогда staging | config, сценарии с нестандартными meta-каталогами |
| state-machine.md | §4 (INTEGRATED→DONE) | примечание: «коммит создаётся `integration-commit` (GIT_OP, event id — каноническое evidence перехода)»; строка 94 (INTEGRATED semantics) — ссылка на команды §2a | Orchestrator, переходы |
| workflows/dev-loop.md | STEP_05 | preconditions = `integration-check`; действия 1/2/4/5/6/9 привязаны к `integration-merge [–op clear-conflict]`, `reset-staged`, `integration-commit`, `worktree-remove`/`branch-delete`; маршруты не меняются | Orchestrator |
| — | STEP_09 | финализация по фазам `finalize` (схема §2.8 плана); pr: push = команда, PR-создание — агент; noop: вызов команды-маркера + index-запись | Orchestrator |
| commands/exec.md | continuation step 1 | plan_base-сверка: `plan-base-check` → meta: `plan-base-fix --cause meta-shift`; substantive: Planner-верификация → `--cause verification-pass`; тексты событий/причин не меняются | Orchestrator |
| — | step 9 | порядок 9a/9b/9c (§5.2 плана): plan-artifacts-commit → branch-create → фиксация plan_base (WAL apply-state); append GIT_OP через WAL | Orchestrator |
| commands/plan.md | step 10 | та же механика 9a/9c без branch-create | Orchestrator |

Не меняются: `commands/index.md` (карта уведомлений — GIT_OP уже routируется как blocker),
SKILL.md §1.1 (зоны не расширяются — git-операции уже в §2а-охвате), `state-schema §4`
(список событий закрыт, новых нет), master-план (только статус при приёмке).

---

## 8. Smoke (`node scripts/dev-loop-fs.smoke.mjs` — расширение)

Каркас — существующий (фикстуры/tmpdir, `cli()`, `gitx()`, sentinel вне зон). Новая секция
работает на **реальном throwaway-репо** (как существующие makeRepo): полный канонический
`state.yaml` (git_templates/integration/plan_base/planning_ref/budget/tasks с title/branch)
+ `log.md` (валидный WAL для `plan-base-fix`), task-ветка, вердикт-файл. Фикстуры:

| # | Сценарий | Ожидание |
|---|---|---|
| 1 | branch-create happy / повторный вызов (идемпотентность `created:false`) / dirty_checkout / not_main_checkout (имитация через task-worktree fixture) | коды и события |
| 2 | integration-check: happy (verdict_ref, verdict pass) / verdict_missing / verdict_rework (`verdict: rework`)/ staging_not_empty / tree_not_clean (user-модификация вне .execution)/ untracked под `.execution` толерируется / wrong_branch (на base) | коды 0/2/3 |
| 3 | integration-merge --op merge happy: staged files list, git_op detail c verdict_ref; повторный вызов → staging_not_empty (re-entry guard) | staged |
| 4 | integration-merge conflict: задача конфликтующая с working-изменением → exit 3, conflicts[], `git diff --cached` содержит unmerged, HEAD не изменился | конфликт-факт |
| 5 | --op clear-conflict: после конфликта → staging/worktree чисты; отказ без конфликта (`no_conflict_state`); foreign_dirty (пользовательский файл в dirty-наборе → отказ, не чистится) | cleanup |
| 6 | e2e §4.2: clear-conflict → интеграционный агент правит task-ветку → повторный merge чист | happy-повтор |
| 7 | integration-commit: subject `"[T1] add auth"`+ тело (§4.1: строки task/attempt/plan/verdict) / staging_empty / task_not_integrated / unknown_placeholder / no_title | коммит+тело |
| 8 | plan-artifacts-commit: happy (openspec/changes/... файл) — коммит на base, subject/тело; skip ignored-пути (`.gitignore`-фикстура); все ignored → committed:false; `planning_ref:null` без флагов → committed:false; artifact вне allowlist / под `.execution/` → 2; wrong_branch | committed/skipped |
| 9 | plan-base-check: no shift / meta-shift (коммиты `dev-loop/`, `.execution/`) / substantive (commit `src/x.ts` → offenders) / `no_plan_base` / не-предок | классификация |
| 10 | plan-base-fix: --cause meta-shift после check → в log.md строка PLAN_BASE_SHIFT, plan_base=new (спавн реального dev-loop-wal); substantive-попытка → 2 `substantive_shift`; no_shift → 2; verification-pass — проходной (detail в журнале); WAL-сбой (битый state) → прокс | WAL-транзакция |
| 11 | finalize squash e2e: stage (checkout base, staged) → commit (subject/body §4.2, task-коммиты список, return-to working → checkout) / конфликт в stage → exit 3, staging цел; → abort-подобный маршрут для пользователя НЕ запускается; red-маршрут: --phase reset → staging чист, ветки на месте; return-to 'base'/'current' | фазы |
| 12 | finalize merge-no-ff e2e: stage → abort (MERGE_HEAD guard, base возвращён) → повторный stage → commit: base-история с per-task коммитами | фазы |
| 13 | finalize pr: bare-repo-фикстура как `<remote>` (локальный path-ремоут, без сети) → push ок, git_op; недостижимый ремоут → 3 `remote_unreachable`; strategy pr без integration.remote → 2 `no_remote`; non-ff → 3 push_failed | push |
| 14 | finalize noop: статус COMPLETED → {noop:true, git-состояние неизменно}; с --phase → 2; strategy_mismatch (state squash, вызов pr) → 2; status_not_completed | guard |
| 15 | шаблоны/arg-surface: рендер default/custom шаблонов; `{{foo}}` → `unknown_placeholder`; branch-name с пробелом/`..` → `bad_branch_name`; неизвестная команда/флаг/missing value | полный отказ-набор |
| 16 | state_malformed (дубли ключа в state.yaml) → exit 2 `state_malformed` для новых команд; существующие `fs-check`/`branch-delete` работают как раньше | ОВ-Г4 |
| 17 | регресс: все 11 существующих фикс-групп текущего smoke зелёные; sentinel вне зон цел; mtime/HEAD-соседи не тронуты после отказов | не-троганность |

Отдельная ассерт-фикстура: grep по новому коду запрещённых argv (`reset --hard`, `--force`,
`clean`, `commit --amend`, rebase) — статическая защита §6.

---

## 9. DoD

1. `node scripts/dev-loop-fs.smoke.mjs` — exit 0, 0 failures; новая секция §8 (1–17) и
   полный регресс существующих групп; в отчёте перечислены фикстуры.
2. Существующие смоуки зелёные непочатые: `lib/state-io.smoke`, `lib/journal.smoke`,
   `dev-loop-wal.smoke`, `dev-loop-op.smoke`, `watchdog.smoke`; diff `scripts/` — расширенные
   `dev-loop-fs.mjs`/`dev-loop-fs.smoke.mjs`, lib-модули не изменены.
3. Существующие 11 команд: behavior, guards, registry, коды — без изменений (смоук это
   фиксирует); registry НЕ расширяется под git-команды (он про worktrees).
4. Все 8 команд реализованы точными последовательностями §2; каждой — предусловия,
   guard-отказы с машинными причинами, `git_op`-payload; событийный набор — только
   `GIT_OP`/`PLAN_BASE_SHIFT` (новых событий не появилось; grep по `LOG_EVENTS`-применению).
5. Коды 0/2/3: каждый отказ маршрутизируется как сейчас (blocker/осмотр); одна JSON-строка;
   `--dry-run` у всех мутирующих (dry-режим ничего не пишет — fixture-ассерты mtime/HEAD).
6. Guards §2a 11–17 enforced; конфликт-факты никогда не разрешаются кодом (`clear-conflict`
   не правит содержимое, только возвращает staged+worktree к HEAD); push только в pr.
7. Композиция с этапом 2 (§5.1 таблица): переходы вокруг git-шагов через `transition`;
   `plan-base-fix` пишет исключительно через spawn apply-state; grep: прямой записи
   state.yaml/log.md в новых участках кода нет.
8. Док-правки §7 применены атомарно; перекрёстная проверка: каждая новая команда упомянута
   в git-lifecycle §2a и в соответствующем workflow/command-шаге (grep-матрица); step 9
   порядок 9a/b/c согласован в exec.md и plan.md.
9. node stdlib only (`node:*` + spawn git); идентификаторы, не пути; одна JSON-строка.
10. Мастер §5/§5a: статус этапа 6 при приёмке; renaming `plan-base-classify` →
    `plan-base-check`/`plan-base-fix` зафиксирован в той же статус-правке.

---

## 10. Риски и открытые вопросы

**Риски**

- **Р1 (главный):** git-мутации в общем чекауте пользователя — самый опасный слой цикла.
  Гашение: guards §2a 11–17, точные argv-перечни, tree-clean пороги, конфликт-факты без
  авто-резолюции, коммиты без откатов, статическая ассерт-фикстура «запрещённые argv».
- **Р2: расхождение state.yaml ↔ git-действительности** (вручную сдвинутая ветка, удалённый
  кем-то чекаут): `rev-parse`/`check-ref-format` проверяются на каждом шаге; расхождение —
  refusal, не авто-исправление.
- **Р3: зависимость от каноничности state.yaml (state-io strict)** — легаси-файлы
  с `duplicate_key`/block-scalar дадут `state_malformed` (2) на новых командах, старые
  команды работают. Гашение: маршрутизация на `check/recover` этапа 1 (тот же класс
  отказа); ре-фиксация state закрывает.
- **Р4: конфликтный staging между шагами** (крах после конфликтного merge): состояние
  стейджинга описано `conflicts[]` в JSON; повторный merge отказывает по предусловию;
  чистка — только `clear-conflict` (guarded). Сценарий в фикстуре 6.
- **Р5: Windows-специфика** (CRLF, `git checkout` блокировки антивирусом): существующие
  паттерны dev-loop-fs (спавн, realpath, junction), фикстуры на throwaway-репо; checkout-отказ →
  3 с осмотром.
- **Р6: тест на pr-стратегии без сети** — локальный bare-ремоут; недостижимость
  проверяется на несуществующем path-ремоуте; сетевые кейсы (auth) — вне смоука:
  локальные path-ремоуты закрывают механику push.
- **Р7: мастер-риск 5 (синк `.agents`)** — вне этапа, до приёмки (ОВ-В5 этапов 1–2).
- **Р8: расширение USAGE/registry повлияет на arg-surface существующих команд** —
  изменение только строки USAGE; смоук фиксирует полный набор.

**Открытые вопросы (default указан; решение с ревью)**

- **ОВ-Г1. `plan-artifacts-commit`:** источники путей артефакта — повторяемый
  `--artifact` (default) vs конфиг-ключ `providers.<id>.artifacts_dir` (закрытая карта
  провайдеров в state-schema §3a). Default: флаги — агент знает фактические пути planning-
  сессии; allowlist из §3.3 ограничивает зону. Расширение = док-правка + карта.
- **ОВ-Г2. meta-пути:** constant+config (`git.meta_paths`, default) vs только константы.
  Default: config-ключ (§7), иначе сценарии с нестандартными meta-каталогами
  неосуществимы без PR.
- **ОВ-Г3. Вердикт-проверка:** минимальный grep (default, обоснование §3.2) vs вызов
  `report-check` этапа 4.
- **ОВ-Г4. Ошибки чтения state в новых командах:** код 2 `state_malformed` (default:
  таблица §2a и коды 0/2/3 сохранены) vs введение кода 4 в §2a (расширение ряда Д3).
- **ОВ-Г5. tree_not_clean порог:** блокировать ВСЕ записи вне `.execution/**` (default,
  doc-faithful) vs толерировать untracked-несвязанные файлы (вход билд-артефактов).
- **ОВ-Г6. integration-commit без machine-факта интеграционного ревью:** скрипт несёт
  doc-mandated `verdict_ref` (task-вердикт), факта интеграционного ревью не проверяет —
  процесс-риск остаётся (не может быть закрыт механикой без нового док-предусловия).
  Default: doc-faithful; опция «требовать evidence-файл интеграционного ревью» = новая
  норма (изменение требования — согласование по глобальной политике документации
  (documentation-governance, п. 2.11)).
- **ОВ-Г7. `verify_pass`-детали:** фиксировать в GIT_OP финализации строку agent'а
  (`--detail` уже передаётся — sufficient) или отдельный флаг `--verified-by` с
  обязательным значением. Default: `--detail`.
- **ОВ-Г8. `branch-create` при `dirty_checkout`:** default — отказ; альтернатива: разрешить
  переключение (изменения переносятся). Default безопаснее (Readiness-базлайн был чист).
- **ОВ-Г9. `plan-base-fix --cause verification-pass` evidence:** требовать существующий
  файл (маршрут-дисциплина этапа 2) vs только detail. Default: только detail (доки
  evidence для этого сценария не задают).
- **ОВ-Г10. apply-state `--set plan_base=<hash>` в 9c:** в этапе 1 `state-write`/apply-state
  проверяют значение `plan_base` (40-симв. hex) — уточнить допустимую валидацию в этапе 1
  (правка этапа 1, не этапа 6; здесь только совместимость формата).
- **ОВ-Г11 (вне этапа).** Синк деплой-копии `.agents` (мастер-риск 5).

---

## 11. Порядок реализации

Каждый шаг заканчивается зелёным поднабором смоука (верификация не откладывается); док-правки
батчами по команде (§7), в приёмку — перекрёстная grep-метрица.

1. **Каркас:** шапка, USAGE, FLAGS (+5), helpers: `readStateFull` (state-io + map ошибок),
   git-таксономия (текущий checkout, `refs/heads`), guards 11–17, префlight (staging/tree),
   вердикт-функция, шаблон-рендер. Вердификация: фикстуры 8/15/16 зелёные; старый смоук
   полностью зелёный (новые команды ещё не вызываются).
2. **branch-create + док-правка §1 (§7).** Вердификация: фикстуры 1.
3. **integration-check + док-правка §2a (guards 11–13, refusal-payload).** Вердификация: 2.
4. **integration-merge (`merge` + `clear-conflict`) + §4-правка шагов 1/2.** Вердификация: 3, 4, 5, 6.
5. **integration-commit (шаблоны, body §4.1) + §4-правка шага 7.** Вердификация: 7.
6. **plan-artifacts-commit (subject/body §4.3) + §7a-правка.** Вердификация: 8.
7. **plan-base-check (meta-листы §3.3) → фикстуры 9.**
8. **plan-base-fix (spawn apply-state) + exec.md-continuation-правка.** Вердификация: 10.
9. **finalize noop/pr + 8a/8c/8d-правки.** Вердификация: 13, 14.
10. **finalize squash/merge-no-ff (фазы) + §8-правка.** Вердификация: 11, 12.
11. **e2e-фикстура полного цикла интеграции** (§5.1: конфликт-факт → резолюция агентом
    (симуляция: только git-действия) → commit → finalize squash) + регресс всех смоуков
    (DoD 1/2) + статический grep запрещённых argv.
12. **Док-правки остатки** (state-schema §3a/config.defaults, state-machine, STEP_05/09,
    exec step 9a–9c, plan step 10) одним батчем; **отчёт:** фикстуры, решения ОВ-Г1–Г10
    (default/альтернативы), diff-обзор (`git diff` — только расширенные два файла),
    обновление master §5/§5a — при приёмке.

## 12. Дополнение скоупа: инцидент 2026-12-10 (R6 остаточные артефакты)

Источник: `docs/reports/incident-20261210-batch-openspec-unimplemented.md` §5/P5; включение
в скоуп — 2026-12-11 (master §9). Место в этапе: обе операции — механика `dev-loop-fs.mjs`
(зона FS по Д1; в этап 1 не переносить). Дефолты помечены; переигрываются на приёмке.

### 12.1 `cycle-remove`: случай «каталог без состояния»

Фон: разрыв между `ITEM_STARTED` и созданием `state.yaml` оставил пустой
`.execution/add-exchange-ui-b20261210/`; `cycle-remove` отказал (`no_state`), каталог стал
нерегистрируемым остатком.

- Команда: `cycle-remove --plan <id> --allow-empty` (новый флаг; без него текущее поведение).
- Случай «пустой каталог»: в `.execution/<plan-id>` нет `state.yaml` **и** нет `log.md`
  (любых журналов) — каталог удаляется, событие `CYCLE_REMOVED_EMPTY` в `loop-log.md`
  через WAL этапа 1 (деталь: план, перечень удалённого, причина `no_state`).
- Случай «есть логи, нет state» (журналированный, незавершённый цикл): **отказ** с перечнем
  файлов — такой каталог подлежит полноценному recovery/cancel, не «пустой чистке».
  Это же правило защищает от случайного удаления работоспособного цикла.
- Guards поверх существующих: идентификатор, realpath, строгая зона
  `<repo>/.execution/<plan-id>`, отказ при любом файле сверх разрешённых.
- Машина-защита против повторения инцидента (в этап 7, не сюда): `item-apply --op start`
  отказывает `no_state`, если `state.yaml` цикла отсутствует — `ITEM_STARTED` не пишется
  по каталогу без состояния. Зафиксировать в док-правке `batch-loop.md` BSTEP_01 (§12 этапа 7).

### 12.2 Политика task-веток после squash-финализации

Фон: 8 task-веток DONE-задач, интегрированных squash'ом, не являются ancestors рабочей ветки —
`branch-delete` (`git branch -d`) отказывает; guard сохраняет их как «cleanup exception».

Дефолт-политика — **keep**: ветки сохраняются как evidence (текущее содержание
`git-lifecycle` §6.4: «task branches with commits are preserved»), но перестают быть
невидимым мусором:

- машиночитаемый перечень в деталях терминального `GIT_OP`-события: `task_branches=<list>`
  (зависимости от расширения реестра этапа 1 нет; перечень собирается из журнала этапом 5);
- `/dev-loop status` (этап 5) показывает блок «сохранённые task-ветки»: ид → коммит →
  «squash-integrated» — сборка из `GIT_OP`-деталей.

Опция на будущее (вводится отдельным шагом при первом доказательном случае, как локи):
`branch-delete --verified-merged` — скрипт проверяет присутствие каждого коммита ветки
в истории рабочей/base-ветки по patch-id (`git diff-tree`/`git patch-id`), при полном
содержании выполняет `git branch -D` с событием. Не вводить заранее: операция
усиливает деструктивную поверхность.

### 12.3 Правки в смоук и доки этапа

Контракт отказов `cycle-remove --allow-empty` (machine-reason обязателен):

| Отказ | Условие | Detail |
|---|---|---|
| `dir_not_empty_logged` | в каталоге есть `log.md` (журналованный, незавершённый цикл) | перечень файлов; маршрут — полноценный recovery/cancel |
| `dir_has_state` | есть `state.yaml` | прежний маршрут полноценной отмены |
| `unexpected_files` | посторонние файлы без state/log | перечень; не guess-классифицировать содержимое |
| guard-отказы §2a | зона/идентификатор/realpath | как в основной таблице |

Док-правки (таблица):

| Файл | Раздел | Суть правки | Потребитель |
|---|---|---|---|
| `git-lifecycle.md` | §2a | строка команды `cycle-remove --allow-empty` + guard-строки таблицы | Orchestrator |
| `git-lifecycle.md` | §6.4 | политика keep + машиночитаемый перечень в `GIT_OP` | журнал/этап 5 |
| `state-schema.md` | §8a | событие `CYCLE_REMOVED_EMPTY` — **расширение закрытого списка** (деталь: план, перечень удалённого, причина), атомарно с командой | журнал |
| `workflows/batch-loop.md` | BSTEP_01 | guard `no_state` в `item-apply --op start` (реализация — этап 7) — ссылка | этап 7 |

Смоук (фикстуры A6.1–A6.7; префикс — не пересекается с основной нумерацией):

| № | Случай | Ожидание |
|---|---|---|
| A6.1 | пустой каталог (нет state/log) | exit 0, каталог удалён, `CYCLE_REMOVED_EMPTY` в loop-log |
| A6.2 | лог без state (`log.md` есть) | отказ 2 `dir_not_empty_logged`, перечень файлов, удаление не выполнено |
| A6.3 | полный цикл с state | прежний отказ (поведение не меняется) |
| A6.4 | мусор без state/log (произвольные файлы) | отказ 2 `unexpected_files`, перечень |
| A6.5 | без `--allow-empty` на пустом каталоге | прежний отказ `no_state` — флаг обязателен |
| A6.6 | событие в журнале: формат строки соответствует §8a (subject=plan-id) | byte-check строки события |
| A6.7 | arg-surface (unknown flag, отсутствующий каталог) | отказ 4 / 2 по USAGE; регресс A6.1–A6.6 |

Место в порядке реализации (§11 этапа): вставка после шага 11 (e2e), до шага 12 —
**11а**: `cycle-remove --allow-empty` + перечень веток в `GIT_OP`-детали +
док-правки таблицы выше; верификация A6.1–A6.7 + регресс старых смоуков.

## 13. Финальные решения open-questions 2026-12-11 (приоритет над §2–§12)

Источник: `docs/plans/dev-loop-scripts-open-questions.md`, решения 20–24 и раздел
«Правки, которые эти решения вносят в планы/доки». Где §2–§12 противоречат §13 —
действует §13.

### 13.1 Meta-пути — только константы

- Meta-префиксы — константы кода: `.execution/`, `dev-loop/`, `openspec/`.
  Ключ `git.meta_paths` в `dev-loop/config.yaml` **не вводится**; правка
  `state-schema` §3a и `config.defaults.yaml` из §3.3/§7 отменяется.
- Тот же константный allowlist — для `plan-artifacts-commit` (артефакты
  провайдера: `openspec/`, `dev-loop/`); `.execution/**` для артефактного коммита
  запрещён.
- Новый meta-каталог = PR в константу (как закрытые списки этапа 1).

### 13.2 `plan_base` 40-hex

- `apply-state --set plan_base=<hash>` валидирует значение как 40-символьный
  hex (git full hash); невалидное → 4 `bad_value`.
- Это аддитивная правка `dev-loop-wal.mjs`/`state-io` этапов 0–1; stage 0/1
  smoke остаются зелёными. `plan-base-fix` передаёт полный `rev-parse` hash.

### 13.3 `CYCLE_REMOVED_EMPTY`

- `lib/journal.mjs` `LOOP_EVENTS` аддитивно расширяется событием
  `CYCLE_REMOVED_EMPTY` (закрытый список — сознательное расширение, атомарно с
  `state-schema` §8a).
- `cycle-remove --allow-empty` пишет событие в `loop-log.md` через
  `dev-loop-wal.mjs append --journal loop-log --subject <plan-id> --event
  CYCLE_REMOVED_EMPTY`; detail — план, перечень удалённого, причина `no_state`.
- Stage 0/1 smoke зелёные после расширения списка.

### 13.4 Подтверждённые решения 22–24

- Verdict-проверка `integration-check`/`integration-commit` — минимальный
  локальный grep `^verdict:\s*pass\s*$`; полный `report-check` не подключается.
- `tree_not_clean` блокирует все записи вне `.execution/**` (как §3.1); известные
  `.execution/**` записи репортятся `known_untracked`.
- Интеграционное ревью не проверяется (артефакта нет); введение нормы — отдельное
  согласование. Риск зафиксирован.

### 13.5 DoD-добавление

- Smoke: meta-классификация constants-only (без config-ключа); `plan_base`
  invalid → 4; `cycle-remove --allow-empty` → `CYCLE_REMOVED_EMPTY` в loop-log;
  stage 0/1 smoke зелёные; все прежние 11 команд `dev-loop-fs` без изменений.

## 14. Приёмка (2026-12-11)

- Статус: approved. `dev-loop-fs` smoke 185/185; WAL 131/131, journal 106/106,
  state-io 150/150, op 227/227, note 133/133, report 102/102, report-parse 62/62,
  watchdog 10/10.
- Независимое ревью: PASS после двух fix-раундов. Закрыты F1 staging ownership
  (three-dot expected set от merge-base; foreign staged сохраняется), F2
  `git_op`-payload на guard/failure, F3 detail, F4 remove→append, F5 failure
  payloads, F6 platform case-folding, F7 diverged-refs/fixtures.
- §13 решения применены: meta-пути только константы, `plan_base` 40-hex,
  `CYCLE_REMOVED_EMPTY`, verdict grep, tree_not_clean, integration review не
  проверяется.
- Известные INFO follow-up: `isExecutionPath` case-sensitive на Windows;
  нет отдельных smoke на reset restore/merge abort/check-ignore/diff failure;
  fs smoke ~160 s, timeout 420 s; reset дублирует `cmdResetStaged` (I5). Не
  блокируют этап 7.
- `dev-loop-report.smoke` обновлён на 185 (regression-обвязка, проверки не
  ослаблены).
