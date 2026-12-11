# План этапа 1 — WAL core (dev-loop-wal.mjs)

- status: approved (2026-12-11)
- date: 2026-12-10
- role: senior-developer, specialization: backend
- master-план: `docs/plans/dev-loop-scripts-plan.md` (этап 1 в таблице §5; решения Д1–Д4; сквозные правила §6)
- план этапа 0: `docs/plans/dev-loop-scripts-stage-0.md` (API lib-модулей §3, политика парсинга §5, смоук §7)

---

## 1. Цель и границы

**Цель.** Журнал и state-файлы становятся управляемыми кодом: каждая WAL-мутация цикла —
вызов CLI вместо ручного редактирования текстом. Append-only запись, аллокация `event_id`,
декларативные правки `state.yaml`, сверка `state.yaml`↔`log.md` (§6 state-schema),
закрытие «незавершённой мутации» (rebuild / компенсирующий ROLLBACK), ведение `index.md`
и `loop-log.md`, `command-launch.marker` (write/check/delete + sha256). Все штампы —
из `utc-now.mjs`.

**Входит:**

- `scripts/dev-loop-wal.mjs` — CLI (команды §2), потребляет `lib/errors.mjs`,
  `lib/state-io.mjs`, `lib/journal.mjs`, `lib/smoke-harness.mjs` этапа 0 без изменений.
- `scripts/dev-loop-wal.smoke.mjs` — смоук CLI (фикстуры §7) по каркасу `smoke-harness`.
- Правки канонических доков (§6 плана), атомарные с кодом.

**НЕ входит (якорь на этап):**

- Валидация переходов, guards, таблицы переходов, cap-ы, slots/areas, routing blockers —
  этап 2. Этап 1 только пишет событие+state атомарно по команде агента: событие обязано
  быть из закрытого списка §4, но законность перехода не проверяется.
- Integrity-проверки переходного уровня «нет задачи в двух активных статусах», git-сверка
  рабочей ветки/branches — этап 2 (git-механика — этап 6). Этап 1 проверяет только
  state↔log и структурные инварианты схемы (§3.5 плана).
- **Не трогаем**: `pending-restart.json` (`restart-requests` уже в `dev-loop-fs.mjs`),
  watchdog, liveness-check, dispatch.json (этап 2), session-note/progress (этап 3),
  `batch.yaml` (этап 7), `dev-loop-fs.mjs` и его парсер `parseStatePaths` (граница
  владения Д1), `utc-now.mjs`, lib-модули этапа 0.
- Форматтеры уведомлений (`RECOVERY_FAILED` текст и т.п.) — этап 5; в этапе 1 агент
  формирует уведомление сам, событие в журнал пишет командой.

**Принципы (мастер §6):** node stdlib only; скрипт принимает идентификаторы (`--repo`,
`--plan`, `--task`), не пути до управляемых файлов; одна JSON-строка на stdout; коды
0/2/3/4; отказ — blocker для агента (не обходить прямой записью).

## 2. CLI: команды, аргументы, вход/выход, коды выхода

```text
node dev-loop-wal.mjs <command> [flags]

Общие флаги: --repo <path> (cwd по умолчанию), --plan <id>, --dry-run.
Пути вглубь .execution/<plan>/ производятся в скрипте; --repo проходит только
git rev-parse --show-toplevel (как в dev-loop-fs). `--plan` валидируется
assertId (^[a-z0-9][a-z0-9-]{0,63}$); `--task`/subject — грамматикой журнала
(^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$, `loop` зарезервирован), поэтому `T1` легален.
Stdout: одна JSON-строка во всех случаях ({"ok":true,...} / {"ok":false,"reason","detail"}).
```

### 2.1 Сводка кодов выхода

Общий маппинг `exitCodeOf` (lib/errors.mjs): refused→2, failure→3, malformed→4.

| Код | Смысл | Типовые `reason` |
|---|---|---|
| 0 | done | — |
| 2 | refusal — ничего не изменено | `unknown_command`, `unknown_argument`, `missing_argument`, `bad_id`, `unknown_event` (ОВ-7), `incomplete_state`, `no_target`, `state_exists`, `no_cycle_entry`, `undecidable`, `no_state` |
| 3 | failure — начатая операция прервана | `append_failed`, `state_write_failed`, `post_write_mismatch`, `ts_unavailable`, `ts_bad_output`, `fs_error` |
| 4 | malformed — вход не соответствует формату | причины парсера этапа 0 (`duplicate_key`, `version_unknown`, `bad_line`, …), `bad_edits`, `bad_item`, `unknown_item_field`, `bad_value`, `entry_exists` (дубль строки index.md) |

Поведение `--dry-run`: все мутирующие команды вычисляют и отчитываются, ничего не пишут
(`{"dry_run":true,"would":...}`). Read-only `check` игнорирует `--dry-run`.

CLI-ошибки аргументов (неизвестный флаг, плохой id, отсутствие обязательного) — `refused`
код 2, как в `dev-loop-fs.mjs` (прецедент `unknown_argument`); `malformed` (4) — для
данных файлов и JSON-значений флагов.

### 2.2 `append` — событие в журнал (обе формы)

```text
append --repo <path> --plan <id> --event <EVENT>
       [--task <task-id>]              # subject; нет --task => subject = 'loop'
       [--detail <text>]               # по умолчанию '-'
       [--journal log|loop-log]        # по умолчанию log
       [--subject <id>]                # только loop-log: переопределение subject
                                       # (plan-id по умолчанию; batch-id — этап 7)
```

- `journal=log` (WAL цикла, `.execution/<plan>/log.md`): `event` ∈ `LOG_EVENTS`
  (закрытый список этапа 0; ОВ-7 §5.2); `event_id = <последний id в log.md> + 1` (ОВ-6
  §5.1); выполняет транзакцию §5 целиком (§3.1): append строки → бамп `state.yaml`
  (`last_applied_event_id`, `updated`) → верификация. Событие без правок полей state —
  легально (право только на счётчики).
- `journal=loop-log` (`.execution/loop-log.md`): строка `<ISO> | <subject> | <EVENT> |
  <detail>`; `event ∈ LOOP_EVENTS ∪ BATCH_EVENTS`; без `event_id`, без записи
  `state.yaml` (§8a: не источник recovery).
- Отказы: `unknown_event` (2), `incomplete_state` (2; в log есть id >
  `last_applied_event_id` — сначала `check`/`recover` §5.2), parse state/log (4),
  `no_state` (2).
- Выход (log):

```json
{"ok":true,"command":"append","journal":"log","plan":"p1","event_id":43,
 "event":"TRANSITION","subject":"T1","ts":"2026-12-10T10:00:00Z",
 "state":{"last_applied_event_id":43,"updated":"2026-12-10T10:00:00Z"}}
```

### 2.3 `apply-state` — событие + декларативные правки `state.yaml` (один вызов)

```text
apply-state --repo <path> --plan <id> --event <EVENT>
       [--task <task-id>] [--detail <text>]
       [--set <path>=<value>]...           # скаляр; value 'null' => set-null;
                                           # для inline-list item-полей — JSON-массив
       [--setnull <path>]... [--reason <text>]   # reason относится к предыдущему setnull
       [--bump <path>[=<n>]]...            # целое +n (по умолчанию 1)
       [--append <path> --item <json>]...  # блок-список: blockers / tasks
       [--remove <path>]...                # селектор с id: blockers[id=B1]
```

- Правок обязателен хотя бы один флаг правки; `--event` обязателен: «нет мутации state без
  события» (WAL, §5 state-schema).
- Грамматика path — этап 0 (`a.b`, `tasks[id=T1].status`, `blockers[0].event_id`); ops
  отображаются 1:1 в Edit[] `editDoc` (`set`/`set-null`/`append`/`remove`; `bump`
  вычисляется в CLI-слое: `getPath` → set(old+n), отказ `bad_value` при нецелом).
- `--set` для inline-list item-полей (`tasks[id=T1].resets`, `depends_on`, `areas`)
  принимает JSON-массив скаляров и применяется валидированным `replace` item'а;
  для остальных путей значение `[`/`{` остаётся скаляром. `null` для item-list → `[]`.
- Проверки перед записью: неполная мутация → 2 `incomplete_state`; `no_target` → 2;
  JSON `--item` невалиден / поле не из дескриптора / отсутствует обязательное поле
  элемента (§3 state-schema: blockers — id/task/category/description/reported_by/event_id/
  since; tasks — id/title/status/iteration/session/infra_retries/branch/worktree/
  depends_on/areas/resets/agent) → 4 `bad_item`/`unknown_item_field`. Опущенные
  элементы с null-семантикой авто-заполняются (`worktree: null # PENDING` и т.п.).
- Авто-поля: `blockers[].event_id` = allocating id этого же события, `since` = ts события,
  если не заданы явно; `last_applied_event_id` и `updated` — всегда (механика §3.1).
- `--detail` свободная часть; в конец detail добавляется машинный суффикс
  ` | ops=<json>` — журнал восстанавливаем (§3.4).
- Выход:

```json
{"ok":true,"command":"apply-state","plan":"p1","event_id":44,"event":"TRANSITION",
 "subject":"T1","edits_applied":[{"op":"set","path":"tasks[id=T1].status","value":"REWORK"}],
 "state":{"last_applied_event_id":44,"tasks[id=T1].status":"REWORK",
          "updated":"2026-12-10T10:05:00Z"}}
```

### 2.4 `state-write` — свежая каноническая запись `state.yaml` (создание цикла)

```text
state-write --repo <path> --plan <id> --from <json>
```

- Событие НЕ добавляет (создание, exec step 4: сначала структура, затем событие обычным
  `append`; READINESS_PASSED получит id 1).
- `--from`: все поля дескриптора §3 `state.yaml`, кроме `version`, `updated`,
  `last_applied_event_id`; `version: 1` пишет скрипт; `updated` = свежий штамп;
  `last_applied_event_id = 0` (ОВ-9 §5.4); задачи/блокеры — элементы с авто-null.
  Присутствие `updated`/`last_applied_event_id`/`version` в `--from` → 4.
- `state.yaml` уже существует → 2 `state_exists` (перезапись только через правки).
- Канонический порядок полей дескриптора (state-io `editDoc` c `canonical: true`).
- Выход: `{"ok":true,"command":"state-write","plan":"p1","created":true,
  "updated":"..."}`.

### 2.5 `check` — сверка `state.yaml`↔`log.md` (read-only)

```text
check --repo <path> --plan <id>
```

- Сравнивается (точный состав §3.5): id-согласованность; целостность формата журнала;
  структурные кросс-ссылки state↔log. Переходная законность — этап 2, git/worktree —
  `fs-check` (оставляется отдельным вызовом).
- Read-only отчёт, всегда exit 0 при доступных файлах (прецедент `liveness-check`);
  маршрутизация — по JSON. Файл недоступен по fs-причине (права, IO) → 3.

```json
{"ok":true,"command":"check","plan":"p1","consistent":false,"verdict":"incomplete",
 "last_applied_event_id":42,"last_log_event_id":44,
 "pending":[{"event_id":43,"subject":"T1","event":"TRANSITION","ts":"..."},
            {"event_id":44,"subject":"loop","event":"PAUSED","ts":"..."}],
 "defects":[{"kind":"damaged","line_no":5,"reason":"bad_line","raw":"..."},
            {"kind":"duplicate_id","line_no":9,"event_id":17}],
 "warnings":[{"line_no":3,"flag":"unknown_event"},{"line_no":7,"flag":"ts_non_canonical"}]}
```

- `verdict`: `consistent` | `incomplete` (pending непуст, state читаем) | `inconsistent`
  (state.last > logMax — потерян хвост журнала; id-разрыв; дубли id; кросс-ссылка не
  сошлась) | `unreadable` (state.yaml не парсится — перечень причин §5 этапа 0; log.md
  непарсим целиком).
- `warnings` — legacy-дефекты чтения (`unknown_event`, `ts_non_canonical`) не блокируют
  append (аллокация от logMax их не видит); блокируют только по решению Orchestrator'а.

### 2.6 `recover` — закрытие неполной мутации (§6 state-schema)

```text
recover --repo <path> --plan <id> [--mode rebuild|rollback] [--detail <text>]
```

- Без `--mode` — авто-выбор (критерии §3.6): все pending-события содержат машинный
  `ops=` → попытка replay: все применяются чисто → `rebuild`; хотя бы одно не
  применяется → `rollback`. Хоть одно событие без `ops=` → exit 2 `undecidable`
  (решение за Orchestrator'ом: явный `--mode rollback` с `--detail`-причиной или
  маршрут RECOVERY_FAILED §6 п.6).
- `rebuild`: pending-события (по возрастанию id) применяются к текущему state doc в
  памяти; одна запись `state.yaml` в конце: правки ops + `last_applied_event_id` =
  последний pending id + `updated` = свежий штамп. События в log НЕ добавляются —
  событие уже есть, дозаапись = запись state.
- `rollback`: ОДНО компенсирующее событие `ROLLBACK` (id = logMax+1, detail: перечень
  откатываемых id + `--detail`-причина); state: поля НЕ меняются (сценарий
  «обрыв между append и state» не писал state), `last_applied_event_id` = id ROLLBACK
  (уточнение семантики §6 п.4 — см. §6 плана, правка доков), `updated` = свежий штамп.
- state.yaml нечитаем (§6 п.5): rebuild на непарсимый запрещён → exit 2
  `state_unreadable` с маршрутом: RECOVERY_FAILED (п.6). Исключение: `append` события
  `RECOVERY_FAILED` допустим при нечитаемом state (log-only, без бампа state) — иначе
  невозможен сам `RECOVERY_FAILED` (§2.2, whitelist из одного имени).
- После успешного recover повторный вызов — no-op (`verdict: consistent`, exit 0;
  идемпотентность).

### 2.7 `marker` — command-launch.marker (§4c)

```text
marker --repo <path> --plan <id> --op write|check|delete
       [--command <name>]       # write; имя команды (exec|plan|pause|resume|cancel|batch)
       [--args <text>]          # точный текст аргументов команды; отсутствует => ''
```

- `write`: перезаписывает всегда (протокол §4c: «write the marker for the command you
  are about to run; затем overwrite»):

```json
{ "schema": 1, "command": "exec", "plan_id": "p1",
  "started_at": "2026-12-09T07:59:22Z", "args_digest": "sha256:<hex>" }
```

  digest = sha256(UTF-8 байтов точного `--args`), префикс `sha256:` как в §4c.
- `check`: `{"ok":true,"command":"marker","op":"check","present":true,"marker":{...},
  "digest_match":true|false|null}` — `digest_match` только при переданном `--args`;
  решение «in flight / умер / resend» остаётся за Orchestrator'ом (его in-flight
  знание, §4c) — скрипт даёт материал, не вердикт. exit 0 в обоих случаях.
- `delete`: idемпотентен; отсутствует → `{"deleted":false}`, exit 0 (шаг «delete at
  every end of the active phase» обязан всегда завершаться успехом).
- Существующий marker с чужим `plan_id` → 2 `foreign_marker`.

### 2.8 `index` — реестр `.execution/index.md` (§8)

```text
index --repo <path> --op create|update [--branch <b>] [--status <s>] [--completed]
```

- `create`: строка `<plan-id> | <status> | <branch> | <stamp> | -`; штампы `created`
  из `utc-now.mjs`; дубли строки plan-id → 4 `entry_exists`.
- `update`: перезапись строки по plan-id (реестр не append-only по дизайну §8);
  `--status`, `--branch` — новые значения; `--completed` — штамп в колонку completed.
  Нет строки для plan-id → 2 `no_cycle_entry`.
- Парсер — собственный 5-полевой split по `|` (не yaml): не 5 полей → 4 `bad_line`.

## 3. Семантика команд

### 3.1 Транзакция мутирующих команд (`append` log-формы и `apply-state`)

Точное отображение 7-шагового протокола §5 state-schema на один вызов:

| Шаг §5 | В команде |
|---|---|
| 1. read state + хвост log | чтение обоих файлов целиком (state-io + journal.validate) |
| 2. неполная мутация → закрыть | предусловие: pending пуст, иначе отказ 2 `incomplete_state` (агент вызывает `check` → `recover`; авто-закрытие внутри мутации запрещено — закрытие мутации является решением) |
| 3. integrity (git) | вне команды: `fs-check`, этап 2+; см. границы §1 |
| 4. transition guard | вне команды (этап 2); этап 1 пишет легальность на доверии агента |
| 5. событие в log, id | compose строки: id = logMax+1, ts = utc-now, detail + `ops=` (apply-state) |
| 6. state целиком | editDoc(правки + last_applied + updated) → serialize → temp+rename |
| 7. верификация | перечитать log последнюю строку (id, формат §4) и state (`last_applied_event_id`, правленные поля) |

**Точный порядок и точка невозврата.**

1. Прелюдия (шаги 1–2, вычисление id/строки/edits) — чистые чтения; любой отказ
   (2/3/4) не изменяет ни один файл.
2. `appendLine` (одна запись, open `'a'`) — **точка невозврата**: после успеха log.md
   содержит событие; откат невозможен по определению (append-only). Все последующие
   отказы — exit 3 с маршрутом `recover`:
   - `state_write_failed`: запись state не удалась (исключение rename/EPERM; temp
     удалён best-effort); state остался прежним → сценарий «обрыв между append и
     state», закрывается `check`/`recover` (§3.6).
   - `post_write_mismatch` (шаг 7 не сошёлся: state.yaml повреждён/частичен при
     rename-окне) → маршрут `recover` — при нечитаемом состоянии RECOVERY_FAILED.
3. Запись state: `fs.writeFileSync(state.yaml.tmp..)` в каталоге цели →
   `fs.renameSync(tmp, target)` — одна видимая транзакция файла; при отказе rename
   оригинал цел.

`loop-log`-форма `append` — одиночный `appendLine` без state; точка невозврата после
записи строки (журнал не откатывается: ошибочная строка — компенсирующее событие §4).

### 3.2 `apply-state`: отображение флагов на Edit[] и проверка элементов

| Флаг | Edit |
|---|---|
| `--set path=v` | `{op:'set', path, value}`; `v='null'` → set-null (значение — канонический `null`, комментарий из `--reason`, нет — комментарий снимается; политика §4.3 этапа 0) |
| `--setnull path` (+`--reason`) | `{op:'set-null', path, reason}` |
| `--bump path[=n]` | `{op:'set', path, value: old+n}`; old читается `getPath`; нецелое → 4 `bad_value` |
| `--append path --item <json>` | `{op:'append', path, item}`; путь — только `blockers`/`tasks` (иные → 2 `no_target`); поля элемента проверяются по дескриптору: неизвестное поле → 4 `unknown_item_field`, отсутствующее без null-дефолта → 4 `bad_item`; `blockers[].event_id`/`since` omitted → авто (id/ts этого события) |
| `--remove blockers[id=B1]` | `{op:'remove', path}`; цель не найдена → 2 `no_target` |

Проверка элементов — структурная (схема §3: состав полей, типы), не переходная:
законность (например, снимать ли блокер категории PLAN) — этап 2/агент.

### 3.3 `check`: что именно сравнивается

1. **id-согласованность (§6 п.2)**: `state.last_applied_event_id` = max id log.md
   (`consistent`); log.md содержит id > state.last → список `pending` (`incomplete`);
   state.last > logMax (`inconsistent`, класс `log_lost_tail` — хвост журнала потерян;
   legal-случаев нет: порядок log-first делает state-впереди невозможным).
2. **Формат журнала (§4)**: `journal.validateLog` — `damaged[]` (структурные), флаги
   (`unknown_event`, `ts_non_canonical`, `bad_subject`), дубли id, id-разрывы.
3. **Кросс-ссылки state↔log** (структурные инварианты этапа): каждый
   `blockers[].event_id` существует среди id log.md; `blockers[].task` ∈ tasks[id] ∪
   {'loop'}; task id уникальны; статусы/категории из закрытых перечислений §3.
4. Вне check (остаётся агенту, этап 2+): две активных записи одной задачи (легально в
   схеме: один status-филд) в смысле «нет задачи в двух активных статусах» переходного
   уровня, существование worktree/branch, git-состояние, `fs-check`.

### 3.4 Машинный суффикс `ops=` (журнал восстанавливаем)

`apply-state` дописывает в detail последнюю часть ` | ops=<json>` — точный список
пользовательских Edit[] (без механических last_applied/updated). Парсер recover:
последний вхождение ` | ops=` до конца строки; JSON невалиден/нет суффикса → событие
«без ops». Пример строки:

```text
43 | 2026-12-10T10:00:00Z | T1 | TRANSITION | REVIEW→REWORK | iter=2 | reason: 1 BLOCKING remark | ops=[{"op":"set","path":"tasks[id=T1].status","value":"REWORK"},{"op":"bump","path":"tasks[id=T1].iteration"}]
```

Это впервые делает истинным утверждение §5 «The log entry contains everything needed to
rebuild state» (сегодня detail — человеческая проза). Пишет суффикс только `apply-state`;
`append` — без ops (правок нет). Док-правка: §4 (§6 плана).

### 3.5 `recover`: критерии выбора ветки

- pending непуст; события разбираются; для каждого: есть валидный `ops=`?
  - нет → авто-режим невозможен → 2 `undecidable`; агент решает (явный rollback с
    записью решения в detail, или RECOVERY_FAILED).
  - да, все применяются к текущему state по порядку id → `rebuild` (правки применены,
    счётчики выровнены; событие НЕ дублируется).
  - да, но хоть одно даёт `no_target`/malformed при replay (proxy «guard-невозможный»;
    настоящая guard-таблица — этап 2, которая заменит этот критерий) → `rollback`.
- `rollback`: state-поля не трогаются (все pending — события, чья state-часть не была
  записана — иначе это был бы не «сценарий обрыва»); пишется одно `ROLLBACK`,
  `last_applied_event_id` = id ROLLBACK, orphan-id'ы pending навсегда сожжены (ОВ-6).
- `rebuild` при нечитаемом state → 2 `state_unreadable` (RECOVERY_FAILED).
- Поведение при прерывании самого recover: rebuild — одна запись state (temp+rename),
  обрыв до rename → state прежний, pending остался, recover повторяем (идемпотентен);
  обрыв после rename — завершено. rollback — appendLine ROLLBACK затем запись state:
  обрыв между ними оставляет pending c ROLLBACK в pending; повторный recover увидит
  ROLLBACK как pending-событие без ops → `undecidable` → агент подтверждает
  `--mode rollback` повторно (детерминированная сходимость; ROLLBACK не дублируется,
  т.к. повторный вызов перезапишет id).

### 3.6 Взаимодействие с step 0 команд (commands/index.md rule 3, exec 0a)

Последовательность механических вызовов шага 0 мутационной команды:

```text
node dev-loop-wal.mjs check --repo <r> --plan <p>
  → consistent                       → дальше по команде (fs-check, pending-restart, 0a marker check)
  → incomplete                       → node dev-loop-wal.mjs recover [--mode ...] → повторить check
  → inconsistent/unreadable          → маршрутообразование §6 (в т.ч. RECOVERY_FAILED)
```

`apply-state`/`append` повторно отказывают `incomplete_state` как страховка, если шаг 0
пропущен. Порядок с `pending-restart.json` и `command-launch.marker` не меняется
(recovery первым, затем restart-requests, затем 0a).

## 4. Транзакционность и отказы, параллельность

- **Сценарий «incomplete mutation»** — точный случай §6 п.4 — закрыт парой
  `check` (диагноз: pending-список) + `recover` (rebuild/компенсирующий ROLLBACK,
  критерии §3.5). Смоук-фикстуры §7 покрывают обрыв на обеих точках (между append и
  state; частичный отказ записи state).
- **Locking**: в канонических доках блокировок нет; дисциплина «одна мутационная команда
  за раз» (commands/index.md rule 1) + single active phase (§4c marker) + ownership §7
  (state.yaml/log.md пишет только Orchestrator; субагенты не пишут) — текущая модель.
  В этапе 1 lock НЕ вводится; взаимное исключение опирается на существующие правила.
  Фиксируется как допущение и открытый вопрос §9 (advisory lock через(marker как
  будущая опция — отдельное решение).
- **Параллельные записи между скриптом и другими процессами**: watchdog/liveness-check
  пишут только свои файлы (watchdog.stop/свои JSON) — пересечений с state.yaml,
  log.md, marker (кроме 0a write) нет.
- **Устойчивость к прерыванию самого процесса скрипта** — §3.1 (точка невозврата),
  §3.5 (идемпотентность recover); temp-файл `state.yaml.tmp..` переживает смерть
  процесса, следующий вызов его игнорирует/переписывает.
- **Windows**: rename поверх существующего на том же томе; EOL каждой строки state
  сохраняется (RawLine этапа 0), новая строка журнала — с EOL соседа (appendLine этапа 0);
  BOM не воспроизводится на записи (§4.8 этапа 0).

## 5. Политики, закрывающие вопросы этапа 0

### 5.1 ОВ-6 — event_id после компенсирующего ROLLBACK

**Решение: монотонный счётчик с выжиганием orphan-id.** Аллокация:

```text
new event_id = (последний разобранный event_id в log.md) + 1   # пустой журнал => 1
```

- `last_applied_event_id` — зеркало «применённого хвоста» (сверка §6), а не источник
  аллокации. Литеральное правило §5 «+1 от last_applied» переопределяется док-правкой
  (§6 плана): orphan-id (событие с id > последнего применённого, отвергнутое ROLLBACK)
  **никогда не переиспользуются**.
- Обоснование: §4 называет счётчик «monotonic within the cycle»; повторное использование
  orphan-id дало бы две строки с одним id — ломает корреляцию
  `blockers[].event_id`, уникальность id в журнале и детерминизм replay. Правило
  re-derive (пересборка id по позиции) отвергнуто: журналы исторически разрежены
  (damaged-строки), позиция не идентична id.
- Реализация без правок lib: `nextEventId({last_applied_event_id: logMax, log,
  strict_uniqueness: true})` — возвращает logMax+1, `id_taken` недостижим, отказ остаётся
  страховкой. Требование согласованности state.last = logMax перед мутацией
  (`incomplete_state`/`inconsistent`) делает случай «logMax < state.last» недостижимым
  при честной дисциплине.

### 5.2 ОВ-7 — закрытость списков событий

**Решение: списки `LOG_EVENTS`/`LOOP_EVENTS ∪ BATCH_EVENTS` закрыты навечно в ранге
«изменяются только правкой кода и доков».** `append`/`apply-state` с именем вне списка →
2 `unknown_event`; опций `--allow-unknown`/расширенного optional-списка НЕ вводим.
Обоснование: карта обязательных уведомлений (commands/index.md),Formatter-этап 5 и
дальнейшая механика опираются на закрытость; validator (`unknown_event` на чтение)
остаётся warning-политикой для legacy-файлов. Новое событие = PR: добавить в
`journal.mjs` + раздел доков (существующий процесс изменений).

### 5.3 Timestamp policy

- Все штампы мутирующих команд — только `utc-now.mjs`, запускаемый скриптом
  **внутри той же команды** (`spawnSync(process.execPath, [utc-now.mjs])`, тот же node):
  drift-класс «агент вручную склеил/придумал штамп» закрывается конструктивно.
- Флагов вида `--ts` на мутирующих командах НЕТ: проштамповать прошлым/оценкой
  невозможно. Выход utc-now проверяется `TS_CANONICAL_RE` и единственностью строки;
  нарушение → 3 `ts_bad_output`; спавн не удался → 3 `ts_unavailable`.
- `check`/`marker check` штампов не требуют; `index create/update`, `state-write`,
  `marker write`, `recover` (ROLLBACK/rebuild `updated`) — потребители штампов.
- Легаси-чтение: минутные штампы в старых строках — `ts_canonical:false`, но не
  дефект (этап 0 §5.23); offset/millis — flag `ts_non_canonical` (§5.24 этапа 0).
  Дефект — только новая неканоническая запись.

### 5.4 ОВ-9 — начальное `last_applied_event_id`

**0** при `state-write` (создание); первый event_id = 1. Пин в `state-write` и в
док-правке §3/§5.

### 5.5 Подтверждение политик парсера этапа 0 (ОВ-2..ОВ-5, ОВ-8)

Потребление этапом 1 фиксирует defaults этапа 0 как окончательные для WAL-слоя:

| ОВ | Решение (подтверждено) | Следствие для этапа 1 |
|---|---|---|
| ОВ-2 block scalars | отказ `unsupported_block_scalar` | реальный файл с `\|` → все команды 4 → маршрут RECOVERY_FAILED; passthrough не добавляем |
| ОВ-3 дубли ключей | отказ `duplicate_key` | WAL не согласен с двусмысленностью |
| ОВ-4 `version` отсутствует | отказ `version_missing` | дискриминатор обязателен |
| ОВ-5 числа с ведущим нулём | чтение — строка как есть; **запись**: целевой тип поля требует `^[1-9]\d*$\|^0$`, иначе 4 `bad_value` | `--set session=09` → 4 |
| ОВ-8 `~`→`null` | нетронутое — verbatim, мутация — канонический `null` | apply-state/`state-write` пишут `null` (+ reason-комментарий) |

## 6. Правки канонических доков

Атомарно с кодом (Д4). Для каждой: файл → раздел → суть → потребители.

| Файл | Раздел | Суть правки | Кто потребляет |
|---|---|---|---|
| `references/state-schema.md` | §4 (Append mechanics) | Запись `log.md`/`loop-log.md` — только через `dev-loop-wal.mjs append|apply-state`; `Add-Content`/`>>`-текст исключается из требований (сохраняется для ещё не скриптованных файлов — до этапа 3); «damaged line → компенсирующее событие» работает через `recover` | Orchestrator (все WAL-мутации), workflows STEP_01–02, smoke |
| — | §4 (event_id) | Правило аллокации: `(последний id в log.md)+1`; orphan-id не переиспользуются; `last_applied_event_id` — зеркало применённого хвоста (ОВ-6 закрыт) | `append`, `recover`, консистентность §6 |
| — | §4 (format/detail) | Нормативный суффикс `ops=<json>` в detail событий `apply-state` + пример строки (§3.4) | `recover`, replay, будущие этапы |
| — | §4 (Mandatory events) | Списки закрыты навечно; append вне списка отказом `unknown_event` (ОВ-7) | любые append; formatter (этап 5) |
| — | §4 (Timestamp protocol) | Штампы журнала берутся командой из `utc-now.mjs` внутри вызова; таблица остаётся для не-скриптованных потребителей (progress/state — до этапа 3) | все мутации журнала |
| `references/state-schema.md` | §5 (Write protocol) | Перекладывание шагов на команды: шаги 1–2 = `check` (и предусловие команд), шаг 3 = integrity вне этапа 1 (fs-check/этап 2), шаг 4 = guards (этап 2; «что остаётся агенту»: решение о переходе, guard, git-механика, launch/dispatch), шаги 5–7 = один вызов `apply-state`/`append` (таблица соответствия §3.1 плана; верификация шага 7 внутри команды) | Orchestrator, state-machine §8, workflows |
| — | §6 (Recovery) | Шаги 1–2 = `check`; п.4 = `recover` (критерии rebuild/rollback §3.5; уточнение текста rollback: «поля state откатываются к снапшоту до отвергнутых событий; последним применённым событием становится ROLLBACK — `last_applied_event_id` = id ROLLBACK»); п.5 = ограничение rebuild (нужен парсимый state; иначе RECOVERY_FAILED; whitelist-исключение append RECOVERY_FAILED); п.6 без изменений | `check`/`recover` потребители: commands rule 3, exec/resume |
| — | §9 (Checks on read) | Шаг 0 мутационной команды: вызовы `check`→(pending)`recover`; fs-check/`restart-requests`/маркер-логика остаются; порядок не меняется | все мутационные команды |
| — | §4c (marker) | Механика маркера через `marker` (write всегда перезаписывает, check возвращает `digest_match`, delete идемпотентен); решение in-flight — за Orchestrator'ом; в формат файла добавлено поле `schema: 1` (пример §4c обновлён), sha256-дайджест `--args` — без изменений | exec 0a, план/pause/resume/cancel/batch |
| — | §8 (index.md) | Ведение реестра через `index` (create/update; штампы utc-now) | exec step 4, STEP_07/08/09, cancel |
| — | §8a (loop-log.md) | Append через `append --journal loop-log` (subject: plan-id, `--subject` для batch-id — этап 7) | все команды + batch (этап 7) |
| `commands/index.md` | rule 3 (step 0) | Точная последовательность вызовов (§3.6 плана): `check` → при pending `recover` → повторный `check`; затем `restart-requests` (без изменений), затем 0a; маршрутизация кодов 2/3/4 → blocker/RECOVERY_FAILED как в Д3 | все мутационные команды |
| `commands/exec.md` | step 0a, continuation step 5 | `marker --op write|check|delete` вместо ручной записи/удаления JSON-файла; формулировки протокола 4c не меняются | Orchestrator |
| `references/state-machine.md` | §8 (invariant 1) | Формулировка «каждый переход сопровождается событием (WAL, через `dev-loop-wal.mjs`)» — ссылочная правка без изменения семантики | все переходы |

Мастер-план (`dev-loop-scripts-plan.md`): обновить статус этапа 1 в §5a по факту
приёмки (из «в подготовке»), не править решения.

## 7. Smoke (`node scripts/dev-loop-wal.smoke.mjs`)

Фикстуры — tmp-каталоги `smoke-harness.tmpFixture`; вход через `smoke-harness.cli`
(spawn + последняя JSON-строка). Детерминизм: проверяются формат (TS_RE), структура
JSON, байтовая целостность; точные штампы не ассертятся. Состав:

| Сценарий | Источник в доках | Ожидание |
|---|---|---|
| 1. Happy-полный WAL-цикл | §5 (1–7) | `state-write` (канонический state, last=0) → `append` READINESS_PASSED → id 1, state бамп → `apply-state` TRANSITION (set status, bump iteration, append+remove blocker) → строки в log с `ops=` → `check` verdict consistent |
| 2. Обрыв между append и state | §6 п.4 (incomplete mutation) | fixture: state last=42, log с events 43–44 (с `ops=`) → `check` incomplete, pending=[43,44] → `recover` авто rebuild: pending применены, state fields соответствуют, last=44, событий не добавлено → `check` consistent |
| 3. Компенсирующий ROLLBACK (guard-невозможный) | §6 п.4 (guard no longer holds) | fixture: pending 43 с `ops` → `remove blockers[id=B999]` → авто `rollback`: новое событие ROLLBACK id=45 (44 — orphan сценария «два pending, один неприменим»... при 43 неприменимом rollback пишется id 45 после 44-го orphan), state-поля не изменены, last=45 → следующий `append` получает 46 (монотонность, ОВ-6) |
| 4. Дубль-id / orphan после ROLLBACK | ОВ-6, §6 п.4 | fixture: state last=42, log max=43 (orphan) → `append` отказ 2 `incomplete_state`; после `recover --mode rollback` → `append` id = 45; повторная попытка записать id 43 прямым вызовом `formatLogLine`+appendLine не производится (lib-гарантия: строгий `eventIdIsTaken` зафиксирован в этапе 0) |
| 5. Битый state.yaml | §5 refusal-случаи этапа 0 | fixture с `duplicate_key` / `version: 2` → `append`/`apply-state` 4 с точным reason; `recover` → 2 `state_unreadable` (§2.6); `check` verdict unreadable, defects перечислены; мутации не производятся |
| 6. State отстаёт на N (N=2–3) | §6 п.4 | rebuild применяет цепочку 43,44,45 по порядку; отказ на 44-м → ничего не записано (exit 2, reason `no_target`), сработавший 43 откатывается назад — state остался «42» (in-memory walk) |
| 7. События без `ops=` (legacy/hand-written) | §6 п.4/п.6 | pending из prose-detail → `recover` без `--mode` exit 2 `undecidable`; `--mode rollback` выполняется с записью причины; `--mode rebuild` отказ 2 |
| 8. marker-цикл write/check/delete | §4c | write создаёт/перезаписывает (schema, plan_id, started_at, digest); check → present+digest_match (совпадение/расхождение по `--args`); delete → файл удалён; повторный delete → {deleted:false}, exit 0 |
| 9. index.md / loop-log append | §8, §8a | `index create` / `update --status --completed` (штампы в колонках, дубль → 4, нет строки → 2); `append --journal loop-log` создаёт и дописывает, event вне LOOP_EVENTS → 2 `unknown_event`, state не бампится |
| 10. Верификация шага 7 и отказы записи | §5 п.5–7 | симуляция отказа rename (target-каталог read-only на POSIX / fixture-файл-конфликт): после успешного append exit 3 `state_write_failed`, state байт-в-байт прежний, tmp-файл cleaned; далее recover закрывает |
| 11. Целостность байтов | §4 (Append mechanics), этап 0 §4.1 | после мутаций нетронутые строки state.yaml и журнала байт-в-байт (комментарии, `~`, CRLF-фикстура, BOM-чтение/запись без BOM, неизвестные ключи) |
| 12. Кросс-ссылки state↔log | §3 blockers | `blockers[].event_id` вне журнала / `blockers[].task` без задачи → check inconsistent с дефектом; дубль task id → дефект |
| 13. Timestamp policy | §4 Timestamp protocol | все штампы в JSON-выходах соответствуют `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$`; флаг `--ts` неизвестен (2 `unknown_argument`); state-`updated` перезаписан свежим штампом |
| 14. arg-surface CLI | паттерн `dev-loop-fs.smoke.mjs` | неизвестная команда/флаг → 2 `unknown_command`/`unknown_argument`; отсутствующие обязательные → 2 `missing_argument`; plan-id с `/`,`..`,великими буквами → 2 `bad_id`; task-id `T1` легален, `bad/id`/`T_1` → 2 `bad_id`; битый JSON inline-list `--set` → 4 `bad_edits`; `--edits` как неизвестный флаг → 2 `unknown_argument`; путь-аргумент неизвестного вида → 2 |
| 15. RECOVERY_FAILED whitelist | §6 п.5/п.6 | при нечитаемом state `append --event RECOVERY_FAILED` выполняет log-only добавку, state не тронут; любой другой event → 4/3 с маршрутом на recover |

## 8. DoD

1. `node scripts/dev-loop-wal.smoke.mjs` — exit 0, 0 failures; в отчёте перечислены все
   фикстуры §7 (1–15).
2. Существующие смоуки зелёные непочатые: `dev-loop-fs.smoke.mjs`, `watchdog.smoke.mjs`,
   `lib/state-io.smoke.mjs`, `lib/journal.smoke.mjs`; diff `scripts/` — только два новых
   файла; lib-модули этапа 0 не изменялись.
3. Все команды §2 покрывают ассоциированные шаги §5/§6/§4c/§8/§8a state-schema:
   мутация state невозможна вне `apply-state`/`state-write`; события — вне
   `append`; recovery — вне `check`+`recover`.
4. Append-only в коде: журнал пишется только `appendLine`; док-правка §4 «Append
   mechanics» атомарна с кодом; двойной режим при внедрении исключён (Д4).
5. `event_id` считается кодом по правилу ОВ-6; orphan-id не переиспользуются (фикстуры
   3–4); закрытые списки событий enforced (ОВ-7, фикстура 9).
6. `check`/`recover` покрывают §6: сценарии 2, 3, 5, 6, 7, 15 зелёные; поведение
   idемпотентно (повторный recover/no-op, повторный recover rollback — без дубля ROLLBACK).
7. Коды выхода 0/2/3/4 маршрутизируются по Д3 (каждому отказу — машинный
   reason в JSON); одна JSON-строка stdout во всех случаях.
8. node stdlib only: импорты только `node:*`; `utc-now.mjs` вызывается спавном; без
   сторонних зависимостей.
9. Обратная совместимость `dev-loop-fs.mjs` не нарушена: файл и его смоук не изменялись;
   `parseStatePaths` не дублируется WAL-слоем (граница Д1).
10. Док-правки §6 плана применены все; согласованность: grep по докам не находит
    указаний «записать log.md напрямую» для WAL-файлов без упоминания команды.
11. Штампы — только из `utc-now.mjs` (фикстура 13); нечитаемого-estimate класса в
    записи не существует (нет флагов-штампов).

## 9. Риски и открытые вопросы

**Риски**

- **Р1. Полная перезапись `state.yaml` vs YAML-комментарии**: каждое мутирующее
  `apply-state` сериализует весь doc. Гашение: verbatim-гарантия этапа 0
  (нетронутые строки байт-в-байт) + фикстура 11 ассертит соседние байты/комментарии.
  Дрейф сериализации правок (кавычки, отступы вставок) — уже покрыт фикстурами этапа 0.
- **Р2. Параллельные мутации**: lock не введён (§4). Двойной запущенный Orchestrator
  (нарушение rule 1 / §4c) может чередовать append/state разных событий. Гашение:
  дисциплина в доках (уже канонична), предусловие `incomplete_state`, фиксирование как
  допущение; возможное усиление — открывается как ОВ-В1.
- **Р3. Windows rename/EPERM** (антивирус, синк-файлы): гашение — одна попытка,
  отказ 3 `state_write_failed` с маршрутом recover; state.txt не повреждается
  (tmp+rename), повторы не автоматизируются в этапе 1.
- **Р4. Формат `ops=` как точка сцепки**: парсер recover и writer в одном модуле —
  дрейф невозможен внутри этапа; риск при будущих правках detail-семантики. Гашение:
  формат закреплён в доках (§4) и фикстурах 2/3.
- **Р5. Legacy-журналы без `ops=`**: recover на реальных старых циклах даст
  `undecidable` (решение агента) — ожидаемое поведение, не дефект; документировано в
  правке §6.
- **Р6. Дайджест `--args` зависит от кавычек платформы**: одинаковый resend с иными
  кавычками даст другой digest; решение in-flight — за Orchestrator'ом, digest —
  только подсказка (§4c так и был задуман).
- **Р7. Spавн utc-now на каждый вызов**: ~десятки мс; приемлемо; отказ → явный
  `ts_unavailable` 3, не тихий штамп.
- **Р8. `index.md` рукописные/вариативные строки легаси** → 4 `bad_line` на update;
  маршрут агента: RECOVERY_FAILED/ручное согласование (реестр не WAL, допустимо).

**Открытые вопросы (решение с ревью; default указан)**

- **ОВ-В1.** Advisory lock для мутаций (например, семафор-файл `.execution/<plan>/.mut.lock`
  с pid/ts и тихим stale-правилом) — default: НЕ вводить в этапе 1; вернуться при первом
  доказанном случае параллельной записи.
- **ОВ-В2.** `check` на legacy-файлах с `unknown_event`/`ts_non_canonical`: warning
  (default) или блокирующий дефект для мутаций? default: warning, решение Orchestrator'а
  фиксируется детайлом следующего события.
- **ОВ-В3.** `index`: терпимость к строкам с >5 полями (доп. поля после completed) —
  default: разбирать первые 5, лишнее сохранять verbatim при перезаписи строки.
- **ОВ-В4.** `--detail` с переносами строк → нормализация `\n`→ пробел (default) или
  отказ `bad_value`? default: отказ (detail — одна строка §4).
- **ОВ-В5 (вне этапа).** Механизм синка деплой-копии `.agents` (мастер-риск 5) — до
  приёмки этапа.

## 10. Порядок реализации

Каждый шаг завершается зелёным поднабором смоука (не откладывать верификацию):

1. **Каркас CLI** (`dev-loop-wal.mjs`): parseArgs/dispatch/run по образцу
   `dev-loop-fs.mjs`, `assertId`, маппинг exitCodeOf, спавн `utc-now.mjs`-хелпер
   (валидация регуляркой). Вердификация: смоук стартует; arg-surface для неизвестных
   команд/флагов зелёный; `utc-now`-хелпер возвращает валидный штамп.
2. **`append` (log-форма)** + правило аллокации ОВ-6 + предусловие
   `incomplete_state` + транзакция (append→state-бамп→верификация, tmp+rename). Вердификация:
   фикстуры 1 (частично), 4, 11, 13; отказ `state_write_failed` (10) зелёный.
3. **`apply-state`**: маппинг флагов на Edit[], проверка элементов, суффикс `ops=`,
  dry-run. Вердификация: мутационные/отказные фикстуры (`bad_item`, `no_target`,
   `bad_value`), фикстура 1 полностью.
4. **`state-write`** (ОВ-9). Вердификация: `state_exists`, канонический порядок,
   auto-null поля.
5. **`check`**: id-сверка, validate/flags, кросс-ссылки. Вердификация: фикстуры
   1/2/5/12; read-only (fs mtime unchanged).
6. **`recover`**: разбор `ops=`, авто-выбор, rebuild-walk, rollback, идемпотентность,
   whitelist RECOVERY_FAILED. Вердификация: фикстуры 2, 3, 6, 7, 15.
7. **`marker`** и **`index`**, `--journal loop-log`. Вердификация: фикстуры 8, 9.
8. **Полный смоук + прогон регресса**: новый смоук; смоуки этапа 0, dev-loop-fs,
   watchdog; `node --check` избыточен (импорт грузит модули).
9. **Док-правки §6 плана** тем же коммитом; перекрёстная проверка ссылок (разделы §5/§6
   называют команды, команды ссылаются на разделы).
10. **Отчёт и передача на приёмку**: фикстуры, решения ОВ (в т.ч. закрытие
    ОВ-2..ОВ-9), diff-обзор, статус master §5a.

## 11. Приёмка (2026-12-11)

- Статус: approved. WAL smoke 113/113; регресс state-io 150/150, journal 106/106,
  dev-loop-fs 68/68, watchdog 10/10.
- Независимое ревью: PASS после трёх раундов. Закрыты F1–F14 и N1–N8: damaged/BOM
  event_id, task-id `T1`, прямые записи WAL в доках, `--edits`/inline-list,
  marker schema, `state-write` validation, null-списки, identity-поля, corrupt
  marker, index, lost-tail `RECOVERY_FAILED`, blocker `event_id`, verdict precedence,
  `worktrees_root`, leading-whitespace damaged id, recover missing fields.
- План синхронизирован с принятым кодом: `--task T1`, inline-list `--set`,
  recover 2 `state_unreadable`, marker `schema: 1`, `--edits` удалён.
- Известные MINOR/INFO, не блокирующие этап 2: N9 (list-set переписывает item,
  теряет комментарии/legacy-поля), N10 (relative `worktrees_root`/`execution_dir`
  принимаются), N11–N17 (диагностика check/recover, type-проверки, стиль ссылок).
  N9 учесть при line-level списках; N10 — при усилении `check`.
- `dev-loop-fs.mjs`, lib этапа 0, старые smoke не изменялись.
