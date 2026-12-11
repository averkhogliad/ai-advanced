# План этапа 7 — Batch ledger (dev-loop-batch.mjs)

- status: approved (2026-12-11)
- date: 2026-12-10
- role: senior-developer, specialization: backend
- master-план: `docs/plans/dev-loop-scripts-plan.md` (строка «7. Batch» §5; решения Д1–Д4; сквозные правила §6)
- план этапа 0: `docs/plans/dev-loop-scripts-stage-0.md` (API `state-io`/`journal`/`smoke-harness` §3, парсер §5, каркас смоук §7)
- план этапа 1: `docs/plans/dev-loop-scripts-stage-1.md` (CLI-конвенции §2, spawn-прецедент §5.3, транзакция §3.1, коды §2.1)

---

## 1. Цель и границы

**Цель.** Batch-бухгалтерия кодом: резолюция и валидация очереди, снапшот `batch.yaml`,
item-select и каскад BLOCKED, targeted-sync `backlog.yaml`, детерминированный
systemic-признак, архивация — каждый батч-переход это вызов CLI `dev-loop-batch.mjs`,
события — в `loop-log.md` через `dev-loop-wal.mjs append` (этап 1), файлы — через
`state-io` (этап 0). Суждение остаётся агенту: классификация item-scoped vs systemic
по качественным признакам, approval, уведомления, решения по divergence.

**Входит:**

- `scripts/dev-loop-batch.mjs` — CLI (7 команд, §2).
- `scripts/lib/batch-io.mjs` — lib-слой этапа: дескрипторные чтения `backlog`/queue-file,
  резолюция источников, itemized-валидация, targeted-sync (edit-билдеры + guard),
  replay-сверка `batch.yaml`↔`loop-log`, systemic-скан журнала цикла, грамматики id/detail.
- Расширение `lib/state-io.mjs`: новый kind `'backlog'` и `'config'` (§6) — этап 0 явно
  оставил backlog-дескриптор этапу 7 (план этапа 0 §1 «НЕ входит»).
- `scripts/lib/batch-io.smoke.mjs` + `scripts/dev-loop-batch.smoke.mjs` (§8).
- Правки канонических доков атомарно с кодом (§7).

**НЕ входит (якорь на этап):**

- **Запуск item-циклов** — Orchestrator через штатную `/dev-loop` exec-механику:
  batch-команды не создают cycle-структуру, не пускают сессии, не пишут и не читают
  `state.yaml` цикла (граница владения Д1: полный парсер state.yaml — только WAL-слой;
  batch-слою терминальные статусы цикла не нужны — он работает по сообщениям агента,
  см. §4). `apply-state` этапам 7 не вызывается.
- **Классификация item-scoped vs systemic** — только частично кодом (§4): признак
  «≥ 2 пар SESSION_INTERRUPTED+INFRA_RETRY подряд» детерминирован (`systemic-scan`);
  все остальные признаки (среда сломана, репозиторий недоступен, tooling мёртв) —
  суждение агента; kind — входной аргумент, код маршрутизирует по нему, не решает его.
- Lanes/dispatch-инварианты («batch держит dev lane») — этап 2 / agent (commands/batch
  step 1 остаётся агентским шагом; batch-команды не дублируют lane-проверки).
- Git-финализация (этап 6): результат «finalization green» до item-apply доносит агент.
- Approval-логика (шаг 6 commands/batch), уведомления (этап 5) — агент.
- Watchdog, restart-requests, микро-state — не трогаются.
- Локи/параллелизм — ОВ-В1 этапа 1, без изменений (дисциплина «одна мутирующая
  команда за раз»).
- Деплой-синк `.agents` — после приёмки, вне кода.

**Принципы (мастер §6, этап 1 §1):** node stdlib only; одна JSON-строка на stdout;
коды 0/2/3/4; отказ — blocker; мутации журналов — только через `dev-loop-wal`;
`batch.yaml`/`backlog.yaml` — через state-io (batch.yaml **не WAL** — подтверждено
batch-schema §3: история — последовательность событий в loop-log).

## 2. CLI: команды, аргументы, вход/выход, коды

```text
node scripts/dev-loop-batch.mjs <command> [flags]

Общие флаги: --repo <path> (cwd по умолчанию), --dry-run (мутирующие; вычислить и
отчитаться `{"dry_run":true,"would":...}`). Пути внутрь .execution/ строятся скриптом.
Идентификаторы: --batch <batch-id>, --item <item-id>, --plan <plan-id>.
Грамматики: ITEM_RE = ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ — для item-id и batch-id
(batch-schema §1 показывает `CH-101`; assertId этапа 1 [a-z0-9-] на item не
натягивается); plan-id — assertId конвенция этапа 1.
```

**Идентификаторы vs пути (решение по конвенции).** Управляемые служебные файлы
(`.execution/batch.yaml`, `batch-history/`, `loop-log.md`, `<repo>/dev-loop/backlog.yaml`,
`<repo>/dev-loop/config.yaml`) — никогда не аргументы: путь строится скриптом из
`--repo`. Единственные path-аргументы — `--repo` (прецедент `dev-loop-fs`) и
`--source <path>`: **входные данные пользователя** (queue-file или openspec-selection
§2 batch-schema), read-only, проверки: существует, обычный файл, не содержит `..`.
Обоснование: queue-файл — не управляемый файл Loop'а, а пользовательский ввод
как backlog (`<repo>/dev-loop/backlog.yaml` фиксирован по §1 batch-schema).

| Команда | Мутирует | Назначение |
|---|---|---|
| `queue-resolve` | нет | 3 источника очереди → отфильтрованный список + itemized issues |
| `snapshot` | `batch.yaml` | создание READY-снапшота из конфига+очереди |
| `item-select` | нет | следующий PENDING с requires DONE (+состояние очереди) |
| `item-apply` | `batch.yaml`, loop-log, backlog | item-переходы, каскад, sync |
| `batch-apply` | `batch.yaml`, loop-log | батч-переходы §4 |
| `systemic-scan` | нет | правило «≥2 пар подряд» по журналу цикла |
| `archive` | расположение файлов | move в `batch-history/` + верификация read-only |

### 2.1 Коды выхода

Маппинг `exitCodeOf` (lib/errors.mjs): refused→2, failure→3, malformed→4.

| Код | Типовые `reason` |
|---|---|
| 0 | done |
| 2 | `unknown_command`, `unknown_argument`, `missing_argument`, `bad_id`, `batch_exists`, `no_queue`, `strategy_noop`, `no_active_batch`, `no_item`, `guard_fails`, `batch_divergent`, `archive_exists`, `batch_not_terminal`, `tail_unverifiable`, `systemic_rule` |
| 3 | `fs_error`, `source_unreadable`, `openspec_failed`, `wal_failed`, `batch_write_failed`, `backlog_write_failed`, `archive_move_failed` |
| 4 | причины парсера этапа 0 (`duplicate_key`, `bad_indent`, `unsupported_block_scalar`, …), `queue_invalid` (itemized), `bad_batch` (схема batch.yaml), `bad_backlog`, `bad_config`, `bad_journal` |

`--source` отсутствует/недоступен → 2 `source_missing` (вход не actionable, ничего не
изменено); IO-отказ при чтении существующего → 3 `source_unreadable`.

### 2.2 `queue-resolve` — резолюция+валидация очереди (read-only)

```text
queue-resolve [--source <path>|openspec]     # нет флага ⇒ auto по planning.provider
```

- Источник (batch-schema §2, приоритет):
  1. `--source <path>` — файл. Форма (дискриминатор, ОВ-Г4): первая непустая строка
     начинается с `- ` → queue-file (yaml список формата §1: `id/title/statement`,
     `requires` опционален, `status` игнорируется — «backlog format without the
     backlog's status semantics»); иначе → openspec-selection: один change-id на строку
     (`ITEM_RE`, дубли = issue), `requires: []`.
  2. `--source openspec` — все pending openspec changes: spawn `openspec list --json`
     (cwd=`--repo`, pin `providers.openspec.version` НЕ проверяется кодом — вне этапа);
     контракт вывода: массив объектов с `id`; `title` отсутствует в выводе → `title = id`;
     `statement` = референс `openspec:<change-id>` (форму правит док §7); `requires: []`.
     Распарсить не удалось / CLI завершился не-0 → 3 `openspec_failed` с excerpt'ом
     stderr (ОВ-Г1).
  3. auto — read `<repo>/dev-loop/config.yaml` (kind `'config'`): `planning.provider` →
     `openspec` = форма 2; `builtin` = все записи `backlog.yaml` со `status: queued`,
     file-order. Нет `backlog.yaml` или нет `queued` → 2 `no_queue` (§2: «no queue is
     guessed»).
- Валидация (команда batch.md step 2; itemized в `issues[]`, не первом отказе):
  дубли `id`; `requires` на отсутствующий id; пустой/whitespace `statement`;
  отсутствующие `id`/`title`; `id` не по `ITEM_RE`; пустая резолюция (file-формы) →
  каждая — отдельная запись `{item?, field, reason, detail}`. Непустой `issues[]` →
  exit 4 `queue_invalid`, `ok:false`.
- Выход:

```json
{"ok":true,"command":"queue-resolve","source":{"kind":"queue-file"},
 "provider":null,"queue":[{"id":"CH-101","title":"…","statement":"…","requires":[]}],"issues":[]}
```

  `statement` проходит verbatim (form path↔inline не разрешается скриптом — решение
  принимает Readiness Check цикла, §1 rule 2 batch-schema); проверяется только
  непустота (ОВ-Г1b — формы statement-пути).

### 2.3 `snapshot` — создание `batch.yaml` (READY)

```text
snapshot [--source ...] [--batch-id <id>]     # source — контракт queue-resolve
```

- Guards: `.execution/batch.yaml` существует → 2 `batch_exists` (в т.ч. «an active
  batch» commands/batch step 1); `integration.strategy` из config (`kind 'config'`,
  precedence defaults→config §3a) = `noop` → 2 `strategy_noop`; `queue_resolved()` дал
  `issues[]` → 4 `queue_invalid`.
- Значения: `batch_id` = `--batch-id` (проверка `ITEM_RE` + уникальность в
  `.execution/batch-history/`) или авто `<YYYYMMDD>-batch<n>`, n — минимальное, дающее
  уникальность (§3 «unique within batch-history»; default-форма — ОВ-Г6);
  `status: READY`; `source`: `builtin-backlog` | `file:<path>` | `openspec[:<path>]`
  — буквально по §3 schema: path внутри управляемого файла каноничен (прецедент
  `execution_dir`/`worktrees_root` в state.yaml; конвенция «идентификаторы, не
  пути» — про CLI-аргументы, не про содержимое); `integration_strategy`,
  `on_item_failure` — резолюция из config (defaults
  `config.defaults.yaml`); `updated` = utc-now; `items[]` — резолюция, `status:
  PENDING`, `plan_id: null`, `result: null`, `requires` как в очереди.
- Запись: `editDoc(kind 'batch', canonical:true)` → tmp+rename (прецедент этапа 1
  §3.1). loop-log события НЕТ: READY-создание не переход §4 и событий в закрытом
  списке не имеет. Approval-refusal → удаление файла агентом (`batch-apply` не участвует:
  удаления снапшота команды нет — файл создаётся и читается; при отказе агент удаляет
  `batch.yaml` обычным fs-средством: файл не содержит событий и не является WAL;
  док §7 фиксирует).
- Выход: `{"ok":true,"command":"snapshot","batch_id":"20261210-x","items":3,
  "strategy":"squash","on_item_failure":"continue","status":"READY"}`.
- Идемпотентность: нет (повтор = `batch_exists`, сознательно).

### 2.4 `item-select` — следующий item (read-only)

```text
item-select --batch <id>
```

- Читает `batch.yaml` (kind `'batch'`) + replay-сверка (§5.3, read-only отчёт в этом
  же JSON). Выбор: первый (file-order) item со `status: PENDING` и все `requires` DONE.
  Никакого исполняемого PENDING → `item: null` (вход BSTEP_04). Отдельно:
  `blocked_dependencies` — PENDING-и, у которых требует BLOCKED (диагностика каскада).
- Выход: `{"ok":true,"command":"item-select","batch":"b1","item":{"id":"CH-102",
  "status":"PENDING","requires":["CH-101"],"plan_id":null},
  "counts":{"pending":2,"running":1,"done":1,"blocked":0},"blocked_dependencies":[],
  "replay":{"consistent":true,"unchecked":[]}}`. Расхождение replay не отказывает
  (read-only, mtime неизменен), `consistent:false` + перечень — агент маршрутизирует
  (§5.2).
- `--batch` совпадает с `batch_id` файла; нет файла → 2 `no_active_batch`.

### 2.5 `item-apply` — item-переходы (+каскад, +sync)

```text
item-apply --batch <id> --item <id> --op start|done|blocked
       [--plan <plan-id>]             # start
       [--result <text>]              # done/blocked: base commit | PR ref | essence
       [--kind item-scoped|systemic]  # blocked, обязателен
```

- Guards (все → 2, ничего не изменено): нет файла/`--batch` не совпал →
  `no_active_batch`; item нет → `no_item`; `start`: batch `RUNNING` (PAUSED/BLOCKED →
  `guard_fails`), item `PENDING`, requires DONE; `done`: item `RUNNING`, batch
  `RUNNING|PAUSED`; `blocked`: item `RUNNING|PENDING`, batch running-семейство; repeat
  blocked при batch уже BLOCKED → `guard_fails`.
- Транзакция (порядок и точка невозврата — §5.1):
  1. replay-сверка (мутации при `consistent:false` → 2 `batch_divergent`).
  2. события в loop-log: spawn `dev-loop-wal.mjs append --journal loop-log --subject
     <batch-id> --event <EVENT> --detail <detail>`. Отказ spawn/записи → 3 `wal_failed`.
     Точка невозврата — первый успешный append (§5.1).
  3. `batch.yaml`: item-переход + план-банд.
  4. backlog targeted-sync (§3; только `source == builtin-backlog`).

| op | События (loop-log) | batch.yaml | backlog (§6) |
|---|---|---|---|
| `start` | `ITEM_STARTED`, detail `item=<id> \| plan=<plan-id>` | item→`RUNNING`, `plan_id=<plan-id>` | `status: running`, `plan_id` (divergence-политика §3) |
| `done` | `ITEM_COMPLETED`, detail `item=<id> \| result=<text>` | item→`DONE`, `result` | `status: done` (plan_id остаётся указателем) |
| `blocked kind=item-scoped` | `ITEM_BLOCKED`, detail `item=<id> \| result=<text>`, затем по каскаду `ITEM_BLOCKED` c `dependency=<id>` | item→`BLOCKED`, `result`; routing ↓ | `status: blocked` |
| `blocked kind=systemic` | `BATCH_BLOCKED`, detail `by=systemic \| item=<id> \| reason=<text>` | **item статус не меняется**; batch→`BLOCKED` | нет (item не блокируется) |

- Routing item-scoped (таблица §5 в коде): `on_item_failure` читается из batch.yaml
  (застолблён снапшотом, не config): `continue` → каскад: все PENDING, чьи `requires`
  транзитивно достигают BLOCKED item → `BLOCKED` (+`ITEM_BLOCKED` на каждого,
  `dependency` = прямой блокер, + backlog `blocked`); `stop` → batch→`BLOCKED` +
  `BATCH_BLOCKED` (`by=stop-policy | item=<id>`), каскада нет (batch на паузе).
  `systemic` → всегда batch BLOCKED (независимо от настройки).
- Противоречие-гвард: `blocked --kind item-scoped` при переданном `--plan` выполняет
  `systemic-scan` того плана; ≥2 пар подряд → отказ 2 `systemic_rule` с маршрутом
  переклассифицировать (правило §5 «treated as systemic too» — детерминированное,
  enforced; без `--plan` гварда нет, док §7 предписывает передавать, §4 плана).
- Повтор после обрыва между шагами 2 и 3: см. ОВ-Г7.

### 2.6 `batch-apply` — батч-переходы (таблица §4)

```text
batch-apply --batch <id> --op start|pause|resume|block|complete|cancel
       [--reason <text>] [--requeue <item-id>]...    # resume
```

| op | Guard | batch.yaml | События |
|---|---|---|---|
| `start` | READY | READY→RUNNING | `BATCH_STARTED`, detail `items=<n> \| strategy=<s> \| on_item_failure=<f>` |
| `pause` | RUNNING | RUNNING→PAUSED, `paused_from` фиксируется | `BATCH_PAUSED` |
| `resume` | PAUSED\|BLOCKED | →RUNNING, `paused_from: null`; `--requeue`: item→`PENDING`, `result: null` | `BATCH_RESUMED`, detail `requeue=<ids через ','> \| reason` |
| `block` | RUNNING\|PAUSED | →BLOCKED | `BATCH_BLOCKED`, detail `by=agent \| reason` (ручной путь; системный — через `item-apply`) |
| `complete` | все items DONE\|BLOCKED | →COMPLETED | `BATCH_COMPLETED`, detail `done=<n> \| blocked=<m> \| strategy=<s>` |
| `cancel` | любой | →CANCELLED (активный item-цикл отменяет агент beforehand) | `BATCH_CANCELLED`, detail `reason` |

`paused_from` только для PAUSED (иначе null). Новых событий не вводится (списки §8
закрыты навечно — прецедент ОВ-7 этапа 1; `requeue` деталью `BATCH_RESUMED`).

### 2.7 `systemic-scan` — правило ≥2 пар подряд (read-only)

```text
systemic-scan --plan <plan-id>
```

- Вход: `<repo>/.execution/<plan>/log.md` (только журнал; state.yaml не читается).
  Разбор `journal.mjs validateLog` (этап 0). Правило §5: «Two consecutive
  interruptions with Infra-retries … (≥ 2 `SESSION_INTERRUPTED` + `INFRA_RETRY` pairs
  in a row in its log.md)». Формализация greedy: по событийной последовательности;
  максимальный ран (continuous run) событий только `SESSION_INTERRUPTED`/`INFRA_RETRY`;
  в ране пары считаются жадным слева-направо сканом пары «SESSION_INTERRUPTED,
  INFRA_RETRY» в соседних позициях (`S,S,I` = 1 пара; `S,I,S,I` = 2; `I,S,I` = 1).
  `systemic = max_pairs ≥ 2`.
- Выход: `{"ok":true,"command":"systemic-scan","plan":"p1","systemic":true,
  "pairs":2,"runs":[{"from_line":9,"length":4,"pairs":2}],
  "evidence":[{"line":9,"event":"SESSION_INTERRUPTED"},{"line":10,"event":"INFRA_RETRY"},
              {"line":11,"event":"SESSION_INTERRUPTED"},{"line":12,"event":"INFRA_RETRY"}]}`.
- Повреждения журнала в ране → `pairs` по разборному остатку + `damaged[]` в выход;
  вердикт не занижается молча: повреждённые позиции перечислены (агент видит риск
  недоучёта). Нет log.md → 2 `no_cycle_journal`. `--plan` по assertId.

### 2.8 `archive` — move в batch-history + read-only проверка

```text
archive --batch <id>
```

- Guards: batch `COMPLETED|CANCELLED` иначе 2 `batch_not_terminal` (§9: «On COMPLETED
  or CANCELLED»); `.execution/batch-history/<batch-id>.yaml` существует → 2
  `archive_exists`; `.execution/batch.yaml` нет → 2 `no_active_batch`.
- Действие: rename (та же том) → перечитать архивный файл, проверить байт-в-байт
  идентичность перенесённому тексту и парсимость (`kind 'batch'`); verify, что
  `.execution/batch.yaml` отсутствует. Отказ rename → 3 `archive_move_failed`
  (исходник цел). Repeat при частичном обрыве: rename уже случился → следующий вызов
  читает положение по файлам (архив есть, active нет) → `{"moved":true,"verified":true}`
  (идемпотентное завершение; проверка идентичности содержимого невозможна после
  потери обеих копий — фиксируется в отчёте как `already_moved`).
- Read-only инвариант архива: enforced ownership'ом (никакая команда этапа не пишет
  в `batch-history/` — это единственный writers-набор; FS-атрибут не назначается,
  непортабельно). Проверка после move — в этой же команде.
- Выход: `{"ok":true,"command":"archive","batch":"b1","moved":true,"verified":true}`.

## 3. Ownership `backlog.yaml`: targeted-sync, enforced кодом

Правило (batch-schema §1 rule 4 + §6): Orchestrator правит записи **только** активного
батча, только поля `status` (`running|done|blocked`) и `plan_id`, только targeted
edits; переписать файл целиком запрещено. Enforced так:

1. **Единственный writer-sync — `item-apply`.** CLI не принимает флагов на прочие
   поля backlog: синтаксически невозможно передать запрос на правку `title`,
   `statement`, `requires`, статуса `backlog|queued`, набора записей. Свежая запись /
   `canonical`-перезапись backlog-файла командами этапа не выполняется вовсе.
2. **Path-грамматика правок.** Kind `'backlog'` — корень-список; на уровне doc-модели
   `parseDoc` нормализует его в виртуальный named-корень `entry:` (§6), правки —
   только `entry[id=<item>].status` и `entry[id=<item>].plan_id`.
   `batch-io.assertTargetedEdits(edits, allowedIds)` — машинный guard перед записью:
   каждый edit обязан матчить `^entry\[id=(.+)\]\.(status|plan_id)$`, id ∈ активного
   батча, `status` ∈ {running, done, blocked}; нарушение = внутренний отказ (код 3,
   `sync_guard` — недостижим из CLI, страховка регресса).
3. **Verbatim вместо overwrite.** Правка идёт через `editDoc` (этап 0): нетронутые
   строки (в т.ч. пользовательские комментарии соседних записей) байт-в-байт —
   «full-file rewrite» запрещён не декларацией, а гарантийной моделью сериализации;
   смоук фиксирует соседние байты и комментарии (§8).
4. **Divergence-политика (§6 п.4) детерминирована:**
   - запись есть, текст (`title`+`statement`) совпал → обычная targeted-правка;
   - запись есть, текст изменён → правка применяется (batch.yaml wins), divergence
     фиксируется в `result` item'а (суффикс ` | backlog-divergence`) и в detail
     события (`sync=stale`);
   - записи нет (`editDoc` → `no_target`) → правка невозможна, batch не останавливается:
     в `result` пишется `backlog-missing`, в detail события `sync=missing`; вход
     не воскрешается (п.4), очередь не переписывается;
   - файл `<repo>/dev-loop/backlog.yaml` отсутствует целиком → все правки как
     `missing` (один divergence-факт на вызов).
   Divergence не отказ: sync выполняет то, что возможно, и фиксирует остальное.
5. **Не builtin-источник** (`source != builtin-backlog` в batch.yaml) — sync не
   вызывается вовсе («no synchronization target», §6 п.5); в док-правке — таблица.

Замечание: комментарий ИЗМЕНЯЕМОГО значения при правке удаляется/заменяется по
политике §4.2 этапа 0 (комментарий пользователя у `status: queued` при старте item
не переживает правку) — осознанный перенос политики, см. ОВ-Г3.

## 4. Классификация сбоев: item-scoped vs systemic

Разделение §5 batch-schema. Распределение обязанностей:

| Признак | Решает | Механизм |
|---|---|---|
| Цикл COMPLETED + finalization green | агент (git-verdict, этап 6) | агент передаёт op в `item-apply` |
| Цикл BLOCKED (PLAN / iteration limit / нечёткий blocker) | агент (классификация цикла — суждение) | агент передаёт op/kind |
| RECOVERY_FAILED на собственном state | агент (маршрут этапа 1) | агент |
| Финализация failed по собственной причине item | агент (conflict/красные тесты — суждение) | агент |
| Правило «≥2 пар S+I подряд» | **код** (детерминировано) | `systemic-scan` + guard `systemic_rule` в `item-apply` (§2.5) |
| Репозиторий недоступен, `.execution/` не пишется, tooling планировщика мёртв, инфра-сбои поперёк items | агент (среда — вне журнала) | суждение; кода-свидетельства нет |

Маршрутная таблица §5 — в коде `item-apply` (§2.5): `item-scoped+continue` →
item BLOCKED + каскад; `item-scoped+stop` → item+batch BLOCKED; `systemic` →
batch BLOCKED всегда, item сохраняет статус. Никаких автоматических повторов
BLOCKED item (§5 «no automatic retry»): возврат в игру — только `--requeue` на
resume (решение пользователя, док §7) или новый батч/одиночный exec.

Граница «остаётся агенту»: scan покрывает единственный формулируемый правилом
признак; «среда сломана» суждением не кодифицируется — код не решает kind.
`--kind` — обязательный вход; `item-apply` без `--kind` при op=blocked → 2
`missing_argument`.

## 5. Интеграция с WAL этапа 1 и порядок мутаций

### 5.1 Порядок транзакции мутирующих команд

`batch.yaml` **не WAL** (подтверждено §3 batch-schema: история — события в
loop-log; consistency идеи §6 state-schema применяются к паре
`batch.yaml`+`loop-log.md` ⇒ события первичны, файл — проекция). Отсюда порядок,
согласованный для всех мутирующих команд этапа (прецедент «log first, state second»
§5 state-schema):

1. **Прелюдия** (чистые чтения): batch.yaml + полный `loop-log` (journal lib) →
   replay-сверка (5.3). Любой отказ здесь (2/3/4) ничего не изменил.
2. **События в loop-log** — spawn `dev-loop-wal.mjs append --journal loop-log --subject
   <batch-id> --event … --detail …` (по событию на вызов; каскад — по одному append
   на каскадный item, в порядке file-order). Механика/штамп/id-правила — этап 1;
   штампы из `utc-now.mjs` внутри wal. **Точка невозврата** — первый успешный append.
3. **`batch.yaml`** — `editDoc(kind 'batch')` → serialize → tmp+rename. Отказ →
   3 `batch_write_failed`, файл цел.
4. **backlog targeted-sync** (§3) — только при `source == builtin-backlog`: editDoc →
   tmp+rename; отказ → 3 `backlog_write_failed`; divergence-элементы — в JSON-выходе
   и в деталях событий (уже записанных).

Семантика обрыва после точки невозврата: событие есть, файл не обновлён → следующая
мутирующая команда того же batch останавливается 2 `batch_divergent` (replay найдёт
неприменённые события); маршрут — агент/пользователь: устранить расхождение по
правилу §3 (разрешить из событий) = применить file-часть вручную-декомпозиционно...
default-решение: маршрут RECOVERY_FAILED-подобный — агент вызывает повторный
`item-apply` (idемпотентное завершение file-части не реализовано в этапе 7, ОВ-Г7);
системное разрешение через replay-repair — кандидат на доработку, не в этапе 7.

### 5.2 Replay-сверка (машинный consistency-механизм)

- Каждое batch-событие имеет детерминированный эффект на batch.yaml: ITEM_STARTED
  (item→RUNNING, plan_id), ITEM_COMPLETED (→DONE, result из detail `result=k=v`-часть
  не обязателен — сверяется только статус/plan_id; result свободен), ITEM_BLOCKED
  (→BLOCKED), BATCH_STARTED/RESUMED (status RUNNING; RESUMED + requeue-эффекты),
  BATCH_PAUSED (PAUSED), BATCH_BLOCKED (BLOCKED), BATCH_COMPLETED (COMPLETED),
  BATCH_CANCELLED (CANCELLED). Эффект `--requeue` детерминирован detail'ом
  (`requeue=<ids>`), ITEM_* events читают `item=<id>` из detail.
- **Detail-грамматика batch-событий** (док-правка §7 фиксирует): сегменты через ` | `,
  первые сегменты machine `k=<v>` (`item=`, `plan=`, `dependency=`, `requeue=`,
  `by=`, `sync=`, `result=`), хвост — свободная проза. Replay читает только
  machine-сегменты; событие без узнаваемого префикса — `unchecked` (warning, свёрка
  его пропускает): толерантность к легаси/ручной записи переходного периода.
- Сверка: replay всех событий loop-log c subject == batch_id поверх фактического
  batch.yaml (статусы items, plan_id, статусы batch, paused_from) ⇒ `consistent` /
  перечень расхождений. Полный replay, не хвост (журнал проекта мал; окно-эвристики
  не нужны).
- Использование: мутирующие команды — precondition (`batch_divergent` при
  расхождениях); `item-select`/`systemic-scan`? — нет: сверка только для batch-команд;
  read-only команды возвращают результат свёрки в JSON и не отказывают.

### 5.3 Что подтверждено по формату журналов

- batch-события — subset `LOOP_EVENTS ∪ BATCH_EVENTS` этапа 0 (`BATCH_*` 9 —
  journal.mjs уже знает закрытый список, правки journal.mjs не нужны).
- subject=batch-id легален: `--subject` этапа 1 — только loop-log-формы (шапка
  §2.2 этапа 1 фиксирует «batch-id — этап 7»).
- Один вызов append = одна строка, append-only — точка невозврата согласована с
  этапом 1 (спавн процесса: отказ не оставляет полустроки).
- `--plan` на loop-log-форме append не требуется (subject несёт batch-id); если
  реализация этапа 1 сделает `--plan` обязательным для всех форм — док-правка этапа 7
  уточняет опциональность (ОВ-Г5c).

## 6. Расширение `lib/` этапа 0 (kind backlog, kind config)

Этап 0 явно оставил backlog-дескриптор этапу 7 (план этапа 0 §1: «backlog.yaml
(batch-schema §1) — этап 7: парсер универсален, дескриптор не пишем»). Расширение —
добавление, не модификация: существующие фикстуры/поведение не меняются,
`state-io.smoke.mjs` остаётся нетронутым (покрытие новых kinds — в `batch-io.smoke.mjs`).

| Файл | Изменение | Обоснование |
|---|---|---|
| `lib/state-io.mjs` | +kind `'backlog'` (дескриптор: корень-список `entry`-нормализация, поля id/title/statement/status/requires/plan_id, `status` опционален — queue-file форма без статусной семантики); +kind `'config'` (плоский map глубины ≤3: planning/integration/batch/git/providers, отсутствие ключа → null; версии нет — «version_missing» не применяется) | дублировать yaml-сканер этапа 0 в batch-io — дрейф-риск; сканер/verbatim-движок/`editDoc` переиспользуются как есть |
| `lib/batch-io.mjs` (новый) | резолюция источников (`resolveQueue`, дискриминатор форм, spawn openspec), itemized-валидация, id-грамматики (`ITEM_RE`), detail-грамматика batch-событий, replay-сверка, targeted-sync-билдеры + `assertTargetedEdits`, systemic-скан журнала | весь batch-домен вне CLI; CLI-файл не раздувать (свод stage-1: команды тонкие) |
| `lib/batch-io.smoke.mjs` (новый) | backlog/config-чтения (round-trip, `~`, комментарии), валидации, sync-правки, replay, скан | §8 |

Контракт расширений state-io остаётся прежним (§3.1/3.2 этапа 0); новые kinds не
добавляют новый синтаксис парсера: backlog использует подмножество, уже
поддерживаемое (`-/`-списки плоских карт, inline-списки, кавычки, комментарии,
`~`). Block scalar у `statement` — отказ (ОВ-2 этапа 0) — риск §10.

## 7. Правки канонических доков (атомарно с кодом)

| Файл | Раздел | Суть правки | Потребитель |
|---|---|---|---|
| `references/batch-schema.md` | §1 | Ownership rule 4 уточнён: правки `running|done|blocked`+`plan_id` выполняет `item-apply` (sync-таблица §6), targeted через state-io verbatim; переписывание файла запрещено машинно (нет команды) | Orchestrator, smoke |
| — | §2 | Резолюция очереди — `dev-loop-batch.mjs queue-resolve` (3 источника; дискриминатор форм queue-file/selection; itemized `issues[]`; openspec-контракт `openspec list --json`; авто-config: `planning.provider`); statement-референс форма `openspec:<change-id>` | Orchestrator (шаги 2 commands/batch), agents |
| — | §3 | Ведение batch.yaml — `snapshot`/`item-apply`/`batch-apply` (таблица переходы→команды; «not a WAL» остаётся, добавлена replay-сверка); пример: `plan_id: ~`, `result: ~` → `null` (обе формы канонизируются как в ОВ-8 этапа 0); `source` — форма `file:<path>` подтверждена; batch_id default-форма (`<YYYYMMDD>-batch<n>`) | Orchestrator, /dev-loop status (этап 5) |
| — | §4 | Переходы снабжены командами: READY→RUNNING = `batch-apply --op start`, pause/resume/block/complete/cancel = `batch-apply`; RUNNING→RUNNING = `item-apply` | batch-loop, resume/pause/cancel |
| — | §5 | Failure policy: правило пар — `systemic-scan` (формализация greedy-пары + runs); классификация kind — агент; маршрутизация — `item-apply --kind` (таблица 1:1); guard `systemic_rule` (противоречие item-scoped+scan=true отказ) | Orchestrator, BSTEP_02 |
| — | §6 | Sync — событийно через `item-apply` (таблица op→правки), divergence-политика детализирована (§3 этого плана), не-builtin — нет цели | Orchestrator |
| — | §7 | Item cycle mechanics: statement — из снапшота (не меняется); добавление: item-цикл создаётся штатно, банд `plan_id` — `item-apply --op start`; requeue-диспозиция resume | exec, batch-loop |
| — | §8 | События пишутся `dev-loop-wal append --journal loop-log --subject <batch-id>`; subject=batch-id, ITEM — `item=` в detail; detail-грамматика `k=v`-сегментов (машинная часть) | wal, batch, replay, /dev-loop status |
| — | §9 | Архив — `dev-loop-batch.mjs archive --batch <id>` (move+verify; read-only по ownership) | Orchestrator, BSTEP_04 |
| `workflows/batch-loop.md` | BSTEP_01 | Шаг 1: select = `item-select` (null → BSTEP_04); каскад BLOCKED встроен в `item-apply --op blocked`; шаг 3: цикл запускает Orchestrator штатным exec-механизмом; шаг 4: план-банд/события/sync = `item-apply --op start` | Orchestrator |
| — | BSTEP_02 | Классификация: код-признак `systemic-scan` (обязателен при infra-причинах, guard `systemic_rule`), остальное — агент; маршрутизация = `item-apply` (kind, policy из снапшота); systemic: item статус сохраняется, batch→BLOCKED | Orchestrator |
| — | BSTEP_03/04 | BLOCKED/RESUME — `batch-apply --op block/resume [--requeue]`; COMPLETED — `batch-apply --op complete` + `archive` | Orchestrator |
| — | Preconditions | «batch Approval recorded» — после `batch-apply --op start`; согласованность «batch.yaml consistent with loop-log» — replay-сверка команд | Orchestrator |
| `commands/batch.md` | Steps | Шаг 2 = `queue-resolve` (itemized reject — JSON, код 4); шаг 3 = резолюция стратегии внутри `snapshot` (`strategy_noop`); шаг 5 = `snapshot`; шаг 7 = `batch-apply --op start`; шаг 1 (lanes) и шаги 4/6 (checks/approval) остаются агентскими | Orchestrator |
| `references/state-schema.md` | §8a | loop-log: batch-события через `append` (`--subject` = batch-id; ITEM — `item=` в detail; detail-грамматика); ссылочная правка, семантика не меняется | все append-потребители |
| `docs/plans/dev-loop-scripts-plan.md` | §5a | статус этапа 7 по факту приёмки | регистрация |

Мастер-план §5 строку «7. Batch» при приёмке — статус; решения Д1–Д4 не правятся.

## 8. Smoke

`node scripts/dev-loop-batch.smoke.mjs` (CLI, каркас `smoke-harness.cli`, tmp-фикстуры)
и `node scripts/lib/batch-io.smoke.mjs` (lib: kinds backlog/config, валидации, sync,
replay, скан). Регресс-прогон при приёмке (§11 шаг 9).

| # | Сценарий | Ожидание |
|---|---|---|
| 1 | queue-resolve: queue-file (формат §1: `status` игнорируется, requires) | список verbatim statements; issues=[]; exit 0 |
| 2 | queue-resolve: openspec-selection (id per line) | items с `requires: []`, title=id, statement=`openspec:<id>` |
| 3 | queue-resolve: auto builtin (`queued` файл-порядок; backlog+backlog-смешанный) | только queued; порядок файла |
| 4 | queue-resolve: auto openspec-provider | вызов `openspec list --json`; fixture-заглушка CLI |
| 5 | отказы источника: auto builtin без backlog.yaml / без queued → 2 `no_queue`; файл-источник отсутствует → 2 `source_missing`; недоступен → 3 | коды и reasons точные |
| 6 | валидационные отказы: дубль id; requires на отсутствующий; пустой statement; id мимо ITEM_RE; пустая очередь files | exit 4 `queue_invalid`, все issues перечислены (не первый) |
| 7 | дискриминатор форм: yaml-список vs id-список; битый yaml (tab, block scalar, дубль ключа) → 4 причины этапа 0 | форма определена; отказы 4 |
| 8 | snapshot: резолюция strategy/on_item_failure из config (+ config отсутствует → defaults + `# default` факт), noop → 2 `strategy_noop`; `batch_exists`; уникализация batch-id по batch-history; canonical-запись: байт-проверки (null-поля, порядок полей §3, нет BOM) | файл формата §3 |
| 9 | item-select: полный батч; один кандидат vs требует не-DONE; всё терминально → null; read-only (mtime неизменен); replay-отчёт consistent | по JSON §2.4 |
| 10 | item-apply start: PENDING→RUNNING, plan_id, ITEM_STARTED в loop-log (subject=batch, detail `item=|plan=`), backlog sync running+plan_id; соседние байты/комментарии backlog байт-в-байт | все три файла согласованы |
| 11 | item-apply guards: start при requires не-DONE; start при PAUSED; нет item; repeat start | 2 с точными reasons |
| 12 | item-apply done: RUNNING→DONE, result, ITEM_COMPLETED, backlog done (plan_id сохранён) | согласованность |
| 13 | blocked item-scoped continue (on_item_failure=continue в batch.yaml): item BLOCKED; каскад транзитивный A←B←C (ITEM_BLOCKED ×N с `dependency=`, порядок file-order); backlog blocked ×N | каскад полный; batch RUNNING |
| 14 | blocked item-scoped stop: item BLOCKED, batch→BLOCKED, BATCH_BLOCKED `by=stop-policy`; каскада нет; resume → RUNNING | маршрутизация policy |
| 15 | blocked systemic: item статус НЕ меняется (RUNNING сохранён), batch→BLOCKED, BATCH_BLOCKED `by=systemic` | §5 таблица |
| 16 | guard `systemic_rule`: `--kind item-scoped` + журнал цикла с 2 парами → 2 `systemic_rule`; журнал с 1 парой → мутация выполняется | enforcement правила |
| 17 | backlog divergence: запись отсутствует (`result: backlog-missing`, detail `sync=missing`, batch не остановлен); текст изменён (правка применена + `sync=stale`); backlog целиком отсутствует (все missing) | §3.4 политика |
| 18 | batch-apply: start (READY→RUNNING + BATCH_STARTED), pause/resume (`paused_from` цикл), resume `--requeue` (item→PENDING, result→null, detail `requeue=`), complete (guard не-полный → 2 `batch_not_terminal`; полный → COMPLETED), cancel | таблица §2.6 |
| 19 | systemic-scan: 1 пара → false; 2 пары подряд (S,I,S,I) → true; пары с разрывом (S,I,TRANSITION,...,S,I → 2 ранами по 1) → false; S,S,I → 1; повреждённая строка в ране → pairs по разборному + damaged[] | формализация §2.7 |
| 20 | replay-сверка: обрыв «события записаны, batch.yaml нет» (фикстура-инжекция) → мутации 2 `batch_divergent`; item-select `consistent:false` + перечень; unchecked-легаси-события без префикса → `unchecked[]`, не блокируют | §5.2 |
| 21 | archive: не-terminal → 2; move+verify (байт-в-байт, active отсутствует); destination существует → 2; повтор после move → `already_moved`, exit 0 | §2.8 |
| 22 | arg-surface: неизвестные команда/флаг, missing, `bad_id` (item/batch/plan по грамматикам), `--source` директория/`..`, `--dry-run` на read-only (игнор), одна JSON-строка во всех случаях | паттерн dev-loop-fs.smoke |
| 23 | byte-integrity: после мутаций нетронутые строки batch.yaml/backlog (комментарии, `~`, CRLF, неизвестные ключи) байт-в-байт | этап-0 гарантия на деле |

## 9. DoD

1. `node scripts/dev-loop-batch.smoke.mjs` и `node scripts/lib/batch-io.smoke.mjs` —
   exit 0, 0 failures; фикстуры §8 перечислены в отчёте.
2. Регресс зелёный непочатый: `lib/state-io.smoke.mjs`, `lib/journal.smoke.mjs`,
   `dev-loop-wal.smoke.mjs`, `dev-loop-fs.smoke.mjs`, `watchdog.smoke.mjs`;
   diff `scripts/` — только новые файлы + добавленное расширение `lib/state-io.mjs`
   (только дескрипторы kinds; существующие функции/сигнатуры не меняются), +
   `utc-now.mjs` не изменён.
3. Все 7 команд §2 покрывают §1–§9 batch-schema: очередь/валидация/снапшот/item
   transition/cascade/sync/systemic/arch — каждая операция дока выполняема командой;
   «запуск item-цикла» не появился в CLI (граница §1).
4. Ownership backlog enforced: CLI не принимает флаги на прочие поля;
   `assertTargetedEdits` в цепи записи; verbatim-фикстуры 10/23; full-rewrite-
   команды не существует.
5. События — только через `dev-loop-wal append --journal loop-log` (spawn, точка
   невозврата §5.1); batch.yaml/backlog — только через state-io editDoc (tmp+rename);
   replay-сверка детерминирует consistency-пару (§5.2); `batch_divergent`
   останавливает мутации.
6. Правило ≥2 пар — код (`systemic-scan` + `systemic_rule`), формализация greedy
   зафиксирована в доке §5 (док-правка) и фикстурах 16/19.
7. Коды 0/2/3/4, одна JSON-строка, машинные reasons на каждый отказ; `--dry-run`
   на всех мутирующих.
8. node stdlib only (spawn открывает только `dev-loop-wal.mjs` и, для openspec-ис-
   точника, `openspec` — пользовательский CLI, не зависимость скрипта); стиль
   `dev-loop-fs.mjs` (export-функции, ScriptError, ESM, шапка с контракт-ссылкой).
9. Док-правки §7 применены атомарно; grep-сверка: батч-механика в доках не
   описывается как ручные операции там, где есть команда.
10. Master §5a отмечен по приёмке; отчёт: фикстуры, решения ОВ §10, diff-обзор.

## 10. Риски и открытые вопросы

**Риски**

- **Р1. backlog с пользовательскими комментариями**: правка значения снимает
  комментарий изменяемой строки (политика §4.2 этапа 0); у статуса часто бывает
  комментарий («# выбрано для батча»). Гашение: verbatim соседних строк; политика
  зафиксирована в док-правке §1; ОВ-Г3 (вариант: сохранять комментарий при переносе —
  только после ревью сэмплов).
- **Р2. block scalar у `statement`** (`statement: |` — легальный длинный текст §1):
  этап 0 отказ (`unsupported_block_scalar`, ОВ-2) → queue-resolve целиком 4. Гашение:
  сэмплы реальных backlog до фризе фикстур (Р1 этапа 0); при подтверждении —
  passthrough+flag-решение этапа 0, не новое подмножество.
- **Р3. openspec CLI**: недоступность/вариативный вывод. Спавн отказ → 3
  `openspec_failed` (raw excerpt в detail, агент маршрутизирует EXTERNAL — прецедент
  refusals providers/openspec). Контракт `--json` не гарантирован — ОВ-Г1:
  до реализации зафиксировать фактический вывод CLI в среде; иначе fallback «selection
  через id-список от агента».
- **Р4. Легаси/двойной режим**: ручные batch-события без `item=`-префикса →
  `unchecked[]` (сверка пропускает, предупреждение); смешанная практика
  (часть руками, часть командами) ослабляет replay-гарантию до мутируемого item.
  Гашение: Д4 (этап атомарен), `unchecked[]` в JSON всех сверяющих команд.
- **Р5. Обрыв после точки невозврата**: divergence останавливает батч
  (`batch_divergent`), авторазрешение не реализовано (ОВ-Г7). Явный маршрут агентом;
  приёмлемость сценария подтверждена на этапе 1 (тот же класс точек невозврата).
- **Р6. Расширение state-io** — правка lib этапа 0. Гашение: добавление дескрипторов
  без изменения сигнатур; существующие смоуки зелёные (DoD 2); новые kinds покрыты
  batch-io.smoke.
- **Р7. `paused_from`/`result` орфография `~` vs `null`** в примере §3 batch.yaml —
  канонизация `null` в свежей записи (ОВ-8 этапа 0) + док-правка примера.

**Открытые вопросы (default указан; окончательное решение — с ревью приемкой)**

- **ОВ-Г1.** Контракт openspec CLI в средах: доступность, точная форма `openspec
  list` (`--json`?) и наличие `title` у item. Default: `--json` + `openspec_failed`
  при расхождении; реальный вывод запрошен до реализации.
- **ОВ-Г1b.** Форма statement-референса `openspec:<change-id>` в items[].statement —
  согласовать с providers/openspec («statement source = change artifacts»);
  интерпретация референса остаётся Readiness Check'у цикла.
- **ОВ-Г2.** Item-id/batch-id грамматика `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`: точка
  (`.`) и другие знаки в реальных backlog/openspec-ид? Собрать сэмплы; default —
  без точки.
- **ОВ-Г3.** Комментарии правленых значений backlog (Р1): политика §4.2 этапа 0
  (снимаются) — принять; либо перенос комментария в `result`/detail.
- **ОВ-Г4.** Дискриминатор форм queue-файла (первая непустая `- ` → queue-file):
  ложный выбор на битом yaml? Default: авто-дискриминатор + опция явного
  `--format <queue|selection>`; сэмплы реальных selection-файлов.
- **ОВ-Г5.** Грамматика/состав флагов границы с этапом 1: опциональность `--plan`
  на loop-log-форме append (§5.3), spawn-контракт (`--repo` общий) — сверить с
  реализацией этапа 1 до кода; править конвенцию в док-правке этапа 7, не в этапе 1.
- **ОВ-Г6.** Автоформа batch_id `<YYYYMMDD>-batch<n>`: альтернатива — требовать
  `--batch-id` всегда (решение пользователя в approval-шаге 6); default — авто.
- **ОВ-Г7.** Идемпотентное завершение file-части после обрыва (повтор item-apply,
  видевший `batch_divergent`, дописывает file-часть по replay): default этапа —
  отказ 2; авторазрешение — кандидат после первого реального случая.
- **ОВ-Г8.** `result` валидация: свободный текст (base commit/PR/essence) — не
  проверяем кодом (суждение агент по формату интеграции, этап 6); требуется ли
  машинный префикс (`commit=<sha>`/`pr=<ref>`) для будущего рендера этапа 5?
  Default: не требует.
- **ОВ-Г9.** Replay для чужих batch_id: события субъекта сверяются с активным
  batch.yaml; события прошлых батчей игнорируются (активный — единственный).
  Подтвердить, что архивный батч не может стать активным (нет команды unarchive —
  так и задумано §9).

## 11. Порядок реализации

Каждый шаг заканчивается зелёным поднабором фикстур (верификация не откладывается).
Перед шагом 1 — сбор сэмплов реальных backlog/queue-файлов/вывода openspec (ОВ-Г1,
Г2, Г4, Р1, Р2) — не код.

1. **Каркас CLI** (`dev-loop-batch.mjs`): parseArgs/dispatch/`exitCodeOf`/одна
   JSON-строка по образцу этапа 1 §10.1; ITEM_RE/PLAN-validation; spawn-хелперы
   (`wal-append`, `openspec-list`). Верификация: arg-surface фикстура 22 стартует.
2. **Расширение state-io** (kinds `backlog`, `config`) + `lib/batch-io.smoke.mjs`
   паре чтений/round-trip/отказов. Верификация: существующие смоуки зелёные (прогон).
3. **Резолюция+валидация** (`resolveQueue`, `queue-resolve`): фикстуры 1–7.
4. **`snapshot`** (config-резолюция, canonical-запись): фикстуры 8; byte-check.
5. **`item-select`** + replay-сверка read-only: фикстуры 9, 20 (read-only часть).
6. **`item-apply`** (start/done/blocked + каскад + sync + guard `systemic_rule` +
   spawn wal): фикстуры 10–17 (частично: scan-зависимые после шага 8).
7. **`batch-apply`** (6 переходов, requeue): фикстуры 18.
8. **`systemic-scan` + `archive`**: фикстуры 19, 16, 21; закрыть scan-зависимые
   случаи шагов 6.
9. **Полный прогон**: оба смоука этапа 7; регресс §9 п.2; `--dry-run`-поверхность.
10. **Док-правки §7** тем же коммитом; перекрёстная сверка ссылок
    (batch-schema↔batch-loop↔commands/batch↔state-schema §8a называют команды).
11. **Отчёт и передача на приёмку**: фикстуры, решения ОВ §10, diff-обзор,
    статус master §5a, синк `.agents` (вне кода, после приёмки).

## 12. Дополнение скоупа: инцидент 2026-12-10 (R1 автопродолжение, R3 tooling-freeze)

Источник: `docs/reports/incident-20261210-batch-openspec-unimplemented.md`; решение о включении
в скоуп — 2026-12-11 (master §9). Фоновые команды этапа и их контракты не меняются; ниже только
добавление. Дефолты решений помечены; переигрываются на приёмке.

### 12.1 R1/P1 — машинный инвариант автопродолжения + батчевый stall-watchdog

Фон: оркестратор после `ITEM_COMPLETED` остановился и запросил подтверждение вопреки контракту
(BSTEP_01→BSTEP_02), из-за чего 4 item'а перешли BLOCKED. Контракт предписывает автопродолжение
уже сейчас; дефект — инвариант не является машинно проверяемым.

**A. Read-only команда `continue-check`.**

- Аргументы: `--repo`, `--batch-id` (опц. — при единственном активном батче).
- Входы: `batch.yaml` + хвост `loop-log.md` (через lib этапа 0; события — через journal-парсер).
- Выход — одна JSON-строка:
  `{ state: "continue"|"complete"|"blocked_stop"|"paused"|"systemic_blocked", next_item, reason }`
- Семантика `continue`: существует PENDING-item с `requires` DONE (логика `item-select`) при
  непустой очереди и без системного блокера. Инвариант формулируется машиной: `continue` —
  продолжение **не является decision point**; вопрос пользователю в этом маршруте запрещён
  (вопросы только: material change statement/scope, EXTERNAL-блокер, `on_item_failure: stop`).

Контракт исходов (machine-reason обязателен у каждого state):

| state | Условие | reason |
|---|---|---|
| `continue` | есть PENDING с requires DONE | `next=<id>` |
| `complete` | все item терминальны | `all_terminal` |
| `blocked_stop` | исполняемых нет, остаток BLOCKED (policy continue отработан) | `no_executable` |
| `paused` | batch PAUSED | `batch_paused` |
| `systemic_blocked` | batch BLOCKED (systemic) | `batch_blocked_systemic` |

Коды выхода: **0** — проверка выполнена (любой state, включая терминальные); **2** —
аргументные отказы (`batch_ambiguous` >1 активный батч без `--batch-id`, `unknown_batch`,
`yaml_malformed` — по дефолту Г4 этапа 6), отказ чтения журнала; **3** — IO-сбой чтения
(batch.yaml/loop-log); **4** — не возникает (резерв, как в этапе 4).

**B. Хвост `continuation` в мутационных командах.**

- `item-apply --op done|blocked` и `batch-apply --op block|complete` возвращают
  `continuation: { required: bool, next: <id>|<reason> }` — результат внутреннего `continue-check`
  той же транзакции. Двойной вызов не обязателен для машины, но остаётся для читаемости;
  норма: Orchestrator после обработки item-результата делает dispatch/терминальный переход
  **в том же turn**, без паузы на подтверждение.
- Гонка двух wake-up (synthetic-nudge от stall.mjs + child-completion сессии) не даёт двух
  dispatch: `item-apply --op start` при уже RUNNING/PENDING-переходе item'а отказывает
  `bad_state` (идемпотентность этапа 2/7), а WAL-предусловие этапа 1 не пропускает запись при
  незакрытой мутации. Оба wake-up сходятся к одному continue-check → одному dispatch.

**C. `scripts/dev-loop-stall.mjs` — трекед-бэкграунд-процесс (шаблон `watchdog.mjs`).**

- Старт: `batch-apply --op start` (сразу после `BATCH_STARTED`); аргументы
  `--dir <execution_dir> [--timeout-min <batch.stall_timeout_min>] [--poll-sec 60]
  [--max-lifetime-sec 21600] [--stop-file <execution_dir>/stall.stop]`.
- Условие stall (все условия одновременно): batch RUNNING; очередь непуста; последнее
  item-событие журнала — `ITEM_COMPLETED` (нет `ITEM_STARTED` после него); elapsed > порога;
  активная сессия item-цикла отсутствует (нет свежих `*-s<seq>.state.yaml` активного плана).
- Поведение: здоровое состояние — тишина; stall → exit 2 с JSON
  `{ "reason": "batch_stall", "batch": <id>, "item": <next>, "idle_ms": <n> }`.
  Обработка Orchestrator'ом по словарю wake-up: synthetic-nudge — вызов `continue-check`
  и dispatch; это **не** решение и **не** вопрос пользователю.
- Потребляет `stall.stop` на read (свой единственный write), аналогично `watchdog.stop`.
- Старт/останов: пауза/терминальный переход батча → `stall.stop` создаётся note-командой
  (`stop-file --file stall.stop`) в той же транзакции.

Контракт завершения (по образцу `agent-contracts` §12):

| Exit | stdout | Значение | Обработка Orchestrator'ом |
|---|---|---|---|
| 0 | `{"reason": "batch_paused\|batch_terminal\|stopped\|max_lifetime"}` | тихий останов | остановка не аномалия; рестарт на `batch-apply --op start`/resume |
| 2 | `{"reason": "batch_stall", ...}` | аномалия | wake-up → continue-check → dispatch (см. A/B); не решение |
| 3 | `{"reason": "stall_error", "detail": ...}` | рабочий сбой | continue reactive-протокол (между вызовами); исправить условия (пути, порог) до следующего dispatch |

Деградация без tracked-background-возможности — как у `watchdog.mjs` (реактивный протокол,
запись дефекта); stall.mjs никогда не является предусловием работы.

**D. Конфигурация.** `batch.stall_timeout_min: 10` — ключ `dev-loop/config.yaml` с дефолтом
в `config.defaults.yaml` (прецедент: R18 открытых вопросов — пороги в config, не константы).

**E. Док-правки (таблица; атомарно этапом).**

| Файл | Раздел | Суть правки | Потребитель |
|---|---|---|---|
| `batch-schema.md` | §4 | инвариант автопродолжения (машина-исходы, continue-check) + stall-протокол | Orchestrator |
| `batch-schema.md` | §7 | вопрос пользователю вне маршрута continue запрещён | все роли |
| `workflows/batch-loop.md` | BSTEP_02 | обязательный continue-check/`continuation`-хвост в том же turn; обработка stall (wake-up) | Orchestrator |
| `commands/batch.md` | шаги | вызов batch-apply start → старт stall.mjs; пауза/терминал → stall.stop | Orchestrator |
| `state-schema.md` | §3a | ключ `batch.stall_timeout_min` | конфигурация |
| `config.defaults.yaml` | — | дефолт 10 | этап 0 конфиг-парсер |
| `agent-contracts.md` | §12 | таблица exit-кодов stall.mjs по образцу watchdog (раздел 12 или новый) | Orchestrator |

**F. Смоук (фикстуры D1–D12; нумерация addendum, не пересекается с основной 1–22).**

| № | Случай | Ожидание |
|---|---|---|
| D1 | continue-check, очередь непуста, item исполняем | exit 0, `state: continue`, `next_item` = ид |
| D2 | continue-check, все терминальны | exit 0, `state: complete`, `reason: all_terminal` |
| D3 | continue-check, остаток BLOCKED | exit 0, `state: blocked_stop`, `reason: no_executable` |
| D4 | continue-check при PAUSED / BLOCKED-systemic батче | exit 0, соответственно `paused` / `systemic_blocked` |
| D5 | continue-check, >1 активный батч, нет `--batch-id` | exit 2 `batch_ambiguous` |
| D6 | continue-check, битый batch.yaml / отсутствует | exit 2 `yaml_malformed`; отсутствует — refusal с `batch_missing` |
| D7 | item-apply done → хвост `continuation.required:true, next` | JSON мутационного вызова (фикстура 10 этапа расширяется) |
| D8 | двойной wake-up (два `item-apply --op start` подряд) | второй отказ 2 `bad_state`, без второго ITEM_STARTED |
| D9 | stall.mjs, тишина ниже порога (тайм-мок) | нет вывода (процесс жив) |
| D10 | stall.mjs, тишина выше порога | exit 2 + `batch_stall` JSON с `item` |
| D11 | stall.mjs: PAUSED/TERMINAL батч или in-flight item | тишина без аномалии; `stall.stop` → exit 0 `stopped` |
| D12 | arg-surface stall.mjs (флаги, дефолты, отказ неизвестного) | отказ 4 / дефолты по USAGE; регресс D1–D11 |

DoD-добавление: инвариант автопродолжения подтверждается машиной (continue-check + хвост),
поведенческий промах покрывается synthetic-nudge до истечения порога молчания.

**G. Место в порядке реализации (§10 этапа).** Вставки после шага 8, до шага 9:

- 8а — `continue-check` + `continuation`-хвост в item-apply/batch-apply. Верификация: D1–D8.
- 8б — `dev-loop-stall.mjs` + `stall.stop`-механика (note `stop-file`). Верификация: D9–D12.
- 8в — freeze/preflight/refreeze (§12.2): верификация E-фикстур (ниже).
- Шаг 9 (полный прогон) включает D- и E-фикстуры; шаг 10 — док-правки обеих таблиц (E здесь
  и §12.2).

### 12.2 R3/P6 — tooling-freeze и preflight перед item'ами

Фон: dev-loop skill заменён на ходу (v15→v9) в первом батче дня; guard-скрипт отсутствовал,
`item` умер EXTERNAL-блокером, батч потерян. Замена инструментария должна детектироваться
машиной до dispatch, а не в бою.

**A. `tooling.freeze` в `batch.yaml` при `snapshot` — манифест всех файлов навыка.**

- Freeze покрывает **весь каталог skill**, не только входные скрипты: дрейф доков меняет
  поведение цикла так же, как дрейф скриптов — именно это случилось в инциденте
  (замена v15→v9: канонические доки + отсутствие guard-скрипта). Манифест: относительные
  пути от корня skill (SKILL.md, workflows/, references/, commands/, roles/, providers/,
  harnesses/, scripts/, scripts/lib/) + sha256 каждого файла.
- Запись: `{ "frozen_at": "<ISO>", "root": "<абсолютный корень skill>",
  "files": [ { "path": "SKILL.md", "sha256": "<hex>" }, ... ] }` (+~50 файлов,
  объём поля пренебрежим). Отдельный `scripts`-блок не нужен — единый список.
- Обязательное ядро (отсутствие → отказ snapshot `tooling_missing`): `SKILL.md`,
  `scripts/dev-loop-fs.mjs`, `scripts/utc-now.mjs`. Deviation: `watchdog.mjs`/
  `dev-loop-stall.mjs` — допустимы к отсутствию (деградация уже определена), фиксируются
  `absent`-записью в списке? Нет — их отсутствие в манифесте фиксируется пропуском, а
  preflight требует присутствия только для файлов, попавших в manifest: правило —
  «манифест описывает состояние на момент freeze; любое расхождение при preflight
  (`tooling_changed`)».
- Вычисление корня: файловая родословная запущенного скрипта (`import.meta.url` → каталог
  scripts/ → родитель) — конфиг-ключа не требуется; корень фиксируется в freeze и сверяется
  preflight'ом (замена корня = расхождение).
- Схема `batch.yaml` расширяется опциональным полем — back-compat чтение старых снапшотов
  как «freeze отсутствует» (preflight в этом случае пропускается с флагом
  `tooling_frozen: false`, не отказ).

**B. Preflight в `item-apply --op start`.** Перед записью `ITEM_STARTED`: обход корня,
рекомпьют sha256 каждого файла манифеста, сверка с записанным. Любое расхождение —
изменён файл, файл отсутствует, файл появился, корень другой → отказ 2 `tooling_changed`
с detail: перечень расхождений (путь, ожидаемый/фактический хеш или added/missing).
Item не стартует. Время обхода ~50 файлов — пренебрежимо в контексте dispatch.

**C. Маршрут.** `tooling_changed` — класс системного отказа (§5): батч BLOCKED (действие
не зависит от item'а). Док-правка batch-schema §5 пополняет примеры systemic. Пользовательское
явное продолжение — новая операция:

**D. `batch-apply --op refreeze-tools --reason <текст>`.** Пересчёт манифеста, запись нового
freeze, событие `BATCH_REFROZEN` в loop-log (деталь: причина, перечень расхождений), батч
RUNNING. Смена инструментария остаётся явным решением с журнальным следом.

**E. Док-правки (таблица).**

| Файл | Раздел | Суть правки | Потребитель |
|---|---|---|---|
| `batch-schema.md` | §3 | поле `tooling.freeze` (манифест) + back-compat | этап 7, Orchestrator |
| `batch-schema.md` | §5 | `tooling_changed` как пример systemic | Orchestrator |
| `batch-schema.md` | §7 | preflight перед ITEM_STARTED + refreeze-операция | Orchestrator |
| `state-schema.md` | §8a | событие `BATCH_REFROZEN` — **сознательное расширение закрытого списка** (деталь: причина, расхождения), атомарно с командой | журнал |
| `commands/batch.md` | шаги | preflight/refreeze в потоке item'ов | Orchestrator |
| `batch-schema.md` | §3 | опциональность freeze (старые снапшоты) | этап 0/7 парсеры |

**F. Смоук (фикстуры E1–E10).**

| № | Случай | Ожидание |
|---|---|---|
| E1 | snapshot на подменённом skill-каталоге: манифест записан | byte-check поля; `frozen_at`, количество файлов = фактическому |
| E2 | обязательное ядро отсутствует (нет utc-now.mjs) | отказ snapshot 2 `tooling_missing` |
| E3 | preflight: всё совпадает | pass, ITEM_STARTED пишется |
| E4 | preflight: изменён один файл (док) | отказ 2 `tooling_changed`, detail: путь + хеши |
| E5 | preflight: файл отсутствует | отказ 2 `tooling_changed`, `missing` |
| E6 | preflight: файл добавлен после freeze | отказ 2 `tooling_changed`, `added` |
| E7 | preflight: корень отличен от freeze | отказ 2 `tooling_changed` |
| E8 | refreeze-tools + событие | событие `BATCH_REFROZEN` в loop-log, батч RUNNING, ITEM_STARTED проходит |
| E9 | legacy-снапшот без freeze | пропуск preflight, флаг `tooling_frozen: false` |
| E10 | arg-surface (unknown op, нет --reason у refreeze) | отказ 4 / 2 по USAGE |

DoD-добавление: смена любого файла навыка (док или скрипт) mid-batch детектируется до первого
dispatch; продолжение возможно только явной операцией с причиной и событием.

**G. Место в порядке реализации (§10 этапа).** См. §12.1-G: шаг 8в; snapshot-часть (E1–E2)
встраивается в шаг 4 (`snapshot`), preflight/refreeze (E3–E10) — в шаг 8в; шаг 10 включает
док-правки §12.2-E.

## 13. Финальные решения open-questions 2026-12-11 (приоритет над §2–§12)

Источник: `docs/plans/dev-loop-scripts-open-questions.md`, решения 25–29 и раздел
«Правки, которые эти решения вносят в планы/доки». Где §2–§12 противоречат §13 —
действует §13.

### 13.1 Адаптерная архитектура источников

- Первичны `builtin` (backlog.yaml) и файловый источник; `openspec` — опциональный
  адаптер с явным отказом (`openspec_failed`/`no_queue`), не обязательный.
- `--source openspec` — все pending changes; `openspec list --json` (id, title;
  title отсутствует → id). `statement` — голый `openspec:<change-id>`; форма
  разворачивается Readiness Check выбранным адаптером, не batch-скриптом.
- Авто-источник — `planning.provider` из config: `builtin` → backlog `queued`;
  `openspec` → адаптер; иначе `no_queue` (без угадывания).

### 13.2 Формат очереди и batch_id

- Дискриминатор queue-файла: первая непустая строка `- ` → queue-file, иначе
  selection (id на строку); override `--format queue|selection`.
- `batch_id`: авто `<YYYYMMDD>-batch<n>` (n — минимальный уникальный в
  `batch-history/`), override `--batch-id`; ITEM_RE из `lib/render.mjs` (этап 5),
  не дублировать.

### 13.3 Backlog comments

- При targeted-edit (status/plan_id) комментарий изменяемого значения снимается
  (каноническая запись); комментарии соседних записей и нетронутых полей —
  verbatim. Full-file rewrite запрещён.

### 13.4 `BATCH_REFROZEN`

- `lib/journal.mjs` `LOOP_EVENTS` аддитивно расширяется `BATCH_REFROZEN`
  (сознательное расширение закрытого списка; атомарно `state-schema` §8a).
- `batch-apply --op refreeze-tools --reason` пишет событие через
  `dev-loop-wal.mjs append --journal loop-log --subject <batch-id>`; detail —
  причина + перечень расхождений; stage 0/1 smoke зелёные.

### 13.5 `stall.stop`

- `dev-loop-note.mjs stop-file` расширяется опциональным `--file
  watchdog.stop|stall.stop` (default `watchdog.stop`), allowlist; stage 3 note
  smoke зелёный.
- `dev-loop-stall.mjs` использует `<execution_dir>/stall.stop`; pause/terminal
  батча создаёт его той же note-командой (или `stall.stop` удаляется напрямую
  stall-процессом, если note расширение отклонено — зафиксировать выбор).

### 13.6 Config

- `batch.stall_timeout_min: 10` — ключ `dev-loop/config.yaml`, дефолт в
  `config.defaults.yaml`; `state-schema` §3a описывает.
- `openspec` pin не проверяется кодом (вне этапа); `providers.openspec.version`
  остаётся документацией.

### 13.7 DoD-добавление

- Smoke: три источника (builtin/file/openspec adapter + explicit refusal),
  `--format`, auto/override batch_id, backlog comments, `BATCH_REFROZEN`,
  `stall.stop`, continue-check/stall, tooling freeze E1–E10, D1–D12.
- Stage 0–6 smoke зелёные; `state-io` kinds `backlog`/`config` аддитивны.

## 14. Приёмка (2026-12-11)

- Статус: approved. Batch smoke 138/138; batch-io 63/63; fs 185/185, WAL 131/131,
  journal 106/106, state-io 150/150, op 227/227, note 133/133, report 102/102,
  report-parse 62/62, watchdog 10/10.
- Независимое ревью: PASS + hardening F1–F5. Закрыты: command-доки pause/resume/
  cancel на batch-CLI, `stall.stop` ownership, legacy backlog без `plan_id`
  (allowInsert), BOM backlog, mixed-EOL refreeze, batch-scoped requires.
- §12.1/§12.2/§13 применены: continue-check/continuation/stall, tooling freeze/
  preflight/refreeze/`BATCH_REFROZEN`, адаптеры источников, `--format`, auto
  batch_id, backlog comments, config threshold.
- Известные follow-up: F6 (`batch-io` ~1402 и `state-io` ~1022 строки > 1000 —
  split queue/replay/sync/tooling и backlog-части state-io), F7 (test gaps:
  E4–E7 нет ITEM_STARTED/PENDING, D9 прямой silence, explicit openspec в smoke,
  D11 fresh-session), N2 (`BATCH_REFROZEN` не в notification map), N3 (stale
  `stall.stop`), N4/N5/N6 INFO. Не блокируют приёмку; рекомендуются отдельным
  hardening-этапом.
- Master §5/§5a и `open-questions` обновлены по факту приёмки.
