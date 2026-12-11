# План этапа 0 — Foundation (state-io, journal, smoke-каркас)

- status: approved (2026-12-11)
- date: 2026-12-10
- role: senior-developer, specialization: backend
- master-план: `docs/plans/dev-loop-scripts-plan.md` (этап 0 в таблице §5; решения Д1-Д4; сквозные правила §6)

---

## 1. Цель и границы

**Цель.** Инфраструктура для этапов 1-7 без изменения поведения: общие библиотеки
парсинга/записи yaml-подмножества (`state.yaml`, `batch.yaml`, микро-state) и строк
журналов (`log.md`, `loop-log.md`), плюс универсальный smoke-каркас. Никаких CLI-команд,
никаких новых вызовов из агентов, никаких правок существующих скриптов.

**Входит:**

- `scripts/lib/errors.mjs` — контракт ошибок lib-уровня и маппинг на коды выхода 0/2/3/4 (Д3).
- `scripts/lib/state-io.mjs` — толерантный парсер yaml-подмножества, сохраняющий байты
  (round-trip), тихпированные чтения трёх видов файлов, движок правок, сериализация.
- `scripts/lib/journal.mjs` — parse/format/validate строк `log.md` и `loop-log.md`,
  аллокация `event_id`, append-only запись файла.
- `scripts/lib/smoke-harness.mjs` — общий каркас smoke (check/refusal/фикстурный tmpdir),
  который используют оба новых smoke и будущие smoke этапов 1-7.

**НЕ входит (осознанно, с якорем на этап):**

- WAL-протокол и CLI (`dev-loop-wal.mjs`: append/check/recover/apply-state/marker) — этап 1.
  Этап 0 даёт только примитивы; политику разрешения коллизий id после компенсирующего
  ROLLBACK решает этап 1 (ОВ-6).
- Проверки целостности §6 state-schema (нет задачи в двух статусах, git-сверка) — этап 1.
- Таблицы переходов, guards, slots/areas — этап 2.
- Формат `*-s<seq>.progress.md` (`<ISO> | step | action | artifacts`) — не третья «журнальная»
  строка в этапе 0: API journal устроен так, что третий формат добавляется этапом 3
  (отдельные функции, без ломки существующих). Разбор имён файлов `*-s<seq>.*` — этап 3.
- `backlog.yaml` (batch-schema §1) — этап 7: парсер универсален, дескриптор не пишем.
- JSON-файлы (command-launch.marker, dispatch.json, pending-restart.json) — они не yaml;
  этап 1 читает их существующими `JSON.parse`-хелперами.
- Замена `parseStatePaths` в `dev-loop-fs.mjs` — граница владения по Д1 сохраняется:
  WAL-слой — единственный полноценный парсер state.yaml; `dev-loop-fs.mjs` не трогаем.
- Деплой-синк `.agents` (мастер-риск 5) — после приемки, вне кода этапа.

**Принципы (не отменяются):** node stdlib only; скрипты/модули принимают идентификаторы,
не пути; одна JSON-строка на stdout — только для CLI, у lib-функций вывод — возвращаемое
значение; коды выхода 0 ok / 2 refusal / 3 failure / 4 malformed input; стиль —
`dev-loop-fs.mjs` (export-функции, `ScriptError`-иерархия вместо `Refused`-только, ESM).

## 2. Файлы

Все новые, под `skills/dev-loop/scripts/`. Существующие файлы не изменяются.

| Файл | Ответственность |
|---|---|
| `lib/errors.mjs` (~40 строк) | Классы ошибок lib-уровня: kind `refused`/`failure`/`malformed`; константы EXIT; маппинг kind → код выхода для будущих CLI-обёрток (этап 1). `malformed` = код 4 (расширение ряда по Д3). |
| `lib/state-io.mjs` (~450-550 строк) | Сканер строк yaml-подмножества → модель doc (без «неизвестных линий»); тихпированные чтения kind `state`\|`batch`\|`micro`; валидация `version`; движок правок (set / set-null / append / remove / replace-item); сериализация: байтово-сохраняющий round-trip для нетронутых строк + аккуратная запись правок; свежая запись (canonical). |
| `lib/journal.mjs` (~200-250 строк) | Форматы строк §4 (5 полей: `event_id \| ISO \| subject \| EVENT \| detail`) и §8a (4 поля); `detail` может содержать `\ \| \` (split по первым N разделителям); закрытые списки событий; validate полного журнала (никогда не бросает — собирает повреждения); `lastEventId`, `eventIdIsTaken`, `nextEventId`; `appendLine` (открытие `'a'`, одна запись). |
| `lib/smoke-harness.mjs` (~80 строк) | Каркас: `check(name, cond, detail)`, `refusal(fn)`, `tmpFixture(prefix)` с best-effort очисткой в `finally`, `cli(args, entry)` (spawnSync + разбор последней JSON-строки); итоговый счётчик и `process.exit(0|1)`. Сводит паттерны `dev-loop-fs.smoke.mjs` и `watchdog.smoke.mjs` к одному; существующие smoke не переписываются. |
| `lib/state-io.smoke.mjs` | Фикстуры секции 7 (чтение/round-trip/правки/отказы). |
| `lib/journal.smoke.mjs` | Фикстуры секции 7 (обе формата/validate/id/append/отказы) + проверка каркаса. |

Расположение smoke рядом с модулем (конвенция «`*.smoke.mjs` рядом с тестируемым»,
как `dev-loop-fs.smoke.mjs`); smoke CLI-скриптов будущих этапов останутся в `scripts/`.

## 3. API-сигнатуры

### 3.1 errors.mjs

```js
export const KINDS = { REFUSED: 'refused', FAILURE: 'failure', MALFORMED: 'malformed' };
export const EXIT  = { OK: 0, REFUSED: 2, FAILURE: 3, MALFORMED: 4 };

/**
 * kind: 'refused' — страж/условие, ничего не изменено (код 2)
 *       'failure' — начатая операция прервалась (код 3)
 *       'malformed' — входные данные не соответствуют известному формату (код 4)
 * reason — машинный код ('bad_indent', 'duplicate_key', 'version_unknown', ...);
 * detail — человекочитаемое пояснение. Несовместимо с интерфейсом Refused
 * (dev-loop-fs.mjs): тот остаётся как есть (DoD «не тронут»), эта иерархия —
 * для этапов 1-7.
 */
export class ScriptError extends Error {
  constructor(kind /* string, из KINDS */, reason /* string */, detail /* string */) {}
  // поля: .kind, .reason, .detail
}
export function isScriptError(err /* unknown */) /* boolean */ {}
/** kind → код выхода (REFUSED→2, FAILURE→3, MALFORMED→4; прочее → 3). */
export function exitCodeOf(kindOrError /* string | Error */) /* number */ {}
```

### 3.2 state-io.mjs

```js
/** kind: 'state' (state.yaml §3) | 'batch' (batch.yaml §3) | 'micro' (микро-state §11). */
export const KIND = { STATE: 'state', BATCH: 'batch', MICRO: 'micro' };

/**
 * Разбор текста в модель doc без привязки к схеме:
 *   doc = { kind, eol: '\n'|'\r\n', lines: RawLine[], fields: [Field[]] }
 * RawLine — нетронутая строка с её исходной концовкой (verbatim-хранилище);
 * Field — разобранное поле (ключ/значение/комментарий/отступ), link на строку.
 * Бросает ScriptError('malformed', ...) — все случаи в §5.
 */
export function parseDoc(text /* string */, kind /* string */) /* Doc */ {}

/** Тихпированное чтение §3 соответствующего дескриптора. Бросает ScriptError. */
export function readData(kind /* string */, text /* string */) /* object */ {}

/** Путь в doc: 'a.b', 'tasks[id=T1].status', 'blockers[0].event_id'. */
export function getPath(doc /* Doc */, pathExpr /* string */) /* node|scalar|null */ {}

/**
 * Правка. Возвращает НОВОЕ состояние { doc, text } (иммутабельно).
 * edits: Edit[]; опции:
 *   canonical — записать недостающие по дескриптору поля заново в каноническом
 *   порядке (свежая запись state.yaml при создании цикла, этап 1).
 */
export function editDoc(doc /* Doc */, edits /* Edit[] */, opts = {}) /* { doc, text } */ {}
export function serializeDoc(doc /* Doc */) /* string */ {} // только round-trip, без правок

/**
 * Edit — одна операция правки:
 *  { op: 'set',        path: 'last_applied_event_id', value: 43 }
 *  { op: 'set',        path: 'status', value: 'RUNNING' }
 *  { op: 'set-null',   path: 'paused_from', reason: 'не на паузе' }  // null + комментарий
 *  { op: 'set',        path: 'tasks[id=T1].status', value: 'DONE' }
 *  { op: 'set',        path: 'items[id=CH-101].result', value: 'a1b2c3 (base)', reason: '...' }
 *  { op: 'replace',    path: 'tasks[id=T1]', item: { id: 'T1', ... } }  // вся карта элемента
 *  { op: 'append',     path: 'blockers', item: { id: 'B1', task: 'T2', category: 'EXTERNAL',
 *                                                description: '...', reported_by: 'reviewer',
 *                                                event_id: 40, since: '...' } }
 *  { op: 'remove',     path: 'blockers[id=B1]' }
 * Отсутствие цели (path не найден / id не найден) → ScriptError('refused', 'no_target', ...);
 * цель-список правится только операциями append/remove; скаляр по списку — refused.
 */
```

### 3.3 journal.mjs

```js
/** Закрытые списки событий: §4 (log.md, опциональный WATCHDOG_STOPPED включён) и §8a. */
export const LOG_EVENTS  /* Set<string> (22 обязательных + WATCHDOG_STOPPED) */;
export const LOOP_EVENTS /* Set<string> (LOOP_* 9 + BATCH_* 9) */;

/** Канонический штамп §4: `YYYY-MM-DDTHH:mm:ssZ` (в тон с utc-now.mjs). */
export const TS_CANONICAL_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
/** Мягкий вариант на чтение: допускает минутную точность (пример §4 строка «12:30Z»). */
export const TS_READ_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/;

/**
 * Строка log.md: `<event_id> | <ISO-8601> | <subject> | <EVENT> | <detail>`.
 * detail — «остаток после 4-го разделителя» (может содержать ` | `).
 * ts_canonical: boolean — соответствует ли штамп §4 (историческое `mm`-точное — false).
 * Бросает ScriptError('malformed', 'bad_line', ...) при < 4-х полях или нечисловом id.
 */
export function parseLogLine(line /* string */) /* LogEntry */ {}
/** Строка loop-log.md: `<ISO-8601> | <plan-id> | <EVENT> | <detail>`; аналогично. */
export function parseLoopLine(line /* string */) /* LoopEntry */ {}

/**
 * Полный журнал. НИКОГДА не бросает: сбор повреждений — база для RECOVERY (§6).
 * ok:          damaged.length === 0
 * damaged[]:   структурные дефекты (невозможно разобрать строку) — line_no, reason, raw
 * flags[]:     семантические дефекты: ts_non_canonical (§4 «протокольный дефект»),
 *              unknown_event (не из закрытого списка), bad_subject (не loop и не id)
 * last_event_id: number|null — максимум id по разбираемым строкам
 * empty_lines: число пропущенных пустых строк (не дефект, факт)
 */
export function validateLog(text /* string */) /* Report */ {}
export function validateLoopLog(text /* string */) /* Report (без last_event_id) */ {}

export function lastEventId(text /* string */) /* number|null */ {}
export function eventIdIsTaken(text /* string */, id /* number */) /* boolean */ {}

/**
 * Аллокация §5 шаг 5: new id = last_applied_event_id + 1.
 * strict_uniqueness (default true): id уже есть в log → ScriptError('refused', 'id_taken');
 * false: вернуть id по буквальному правилу §5 (политику после ROLLBACK решает этап 1, ОВ-6).
 * last_applied_event_id > максимального id в log — легально (§6 п.4: state откатился,
 * log хранит orphan-id) и не является отказом здесь.
 */
export function nextEventId({ last_applied_event_id /* number */, log /* string */,
                             strict_uniqueness /* boolean = true */ }) /* number */ {}

/** Сборка строки; бросает ScriptError('malformed') при плохом поле (§7 fixture-набор). */
export function formatLogLine({ event_id /* number */, ts /* ISO §4 */, subject /* 'loop' | id */,
                                event /* из LOG_EVENTS */, detail /* string без \n */ }) /* string */ {}
export function formatLoopLine({ ts /* ISO §4 */, plan_id /* id */, event /* из LOOP_EVENTS */,
                                 detail /* string без \n */ }) /* string */ {}

/**
 * Append-only запись (прецедент §4 «Append mechanics»: только дозапись строки).
 * Открывает файл с 'a', делает ОДНУ запись; файл без исходных строк — создаётся с первой.
 * Гарантирует новую строку на новой физической строке (EOL предыдущей сохранён).
 */
export function appendLine(file /* string (путь строит вызывающий CLI, не агент) */,
                           line /* string без \n */, opts = {}) /* void */ {}
```

## 4. Формат входа/выхода

**Вход lib-функций — тексты файлов и примитивы** (строки/числа). Тихпированная структура
после `readData('state', ...)` (объект; отсутствующие поля → `null`/`[]` по §5; имена
как в state-schema §3, snake_case без переименований):

```js
{
  version: 1,                     // number; отсутствие → malformed 'version_missing', другое число → 'version_unknown'
  plan_id: 'p1', status: 'RUNNING',
  paused_from: null,              // 'RUNNING'|'GATE'|null
  plan_version: 1,                // number|null → отсутствие = null
  planning_provider: 'builtin', planning_ref: null, plan_base: null,   // §3: старые файлы — null
  precondition_cycles: [],        // string[]
  integration: { strategy: 'squash', remote: null },
  git_templates: { task_branch: '…', integration_subject: '…', finalization_subject: '…' },
  working_branch: 'exec/p1', base_branch: 'main',
  worktrees_root: 'D:\\…\\p1',    // string|null
  execution_dir: 'C:\\…\\.execution\\p1',
  last_applied_event_id: 42, updated: '2026-12-10T10:00:00Z',
  budget: { max_parallel: 3, max_iterations_per_task: 15, max_gate_rounds: 3,
            gate_rounds_used: 0, heartbeat_timeout_min: 7 },           // отсутствующее поле → null
  tasks: [{ id: 'T1', title: '…', status: 'REVIEW', iteration: 2, session: 1, infra_retries: 0,
            branch: 'exec/T1-r2', worktree: null, depends_on: ['T3'], areas: ['src/auth'],
            resets: [], agent: 'backend/…' }],
  blockers: [{ id: 'B1', task: 'T2', category: 'EXTERNAL', description: '…',
               reported_by: 'reviewer', event_id: 40, since: '2026-12-10T10:00:00Z' }],
  // неизвестные ключи в data НЕ попадают — живут в doc и переживают serialize (§5.9)
}
```

`readData('batch', …)` — тот же принцип: `version, batch_id, status, paused_from, source,
integration_strategy, on_item_failure, updated, items[]` (элемент: `id, title, statement,
status, requires[], plan_id: null, result: null`). `readData('micro', …)` — плоский набор
§11: `role, attempt|null, session, status('running'|'done'|'failed'|'blocked'),
current_step|null, last_heartbeat, iteration|null, branch|null, worktree|null`;
Planner-вариант (без `attempt/iteration/branch/worktree`) — легален, поля → `null`.

**Выход-запись (`serializeDoc`/`editDoc`).`text`.** Правила:

1. **Verbatim-сохранение.** Нетронутые строки возвращаются байт-в-байт, включая исходный
   EOL, выравнивание, пустые строки, неизвестные ключи, и комментарии всех видов.
   Гарантия: `parseDoc(serializeDoc(doc)).lines` → исходный текст идентичен.
2. **Правка скаляра.** Строка `key: <старое>` заменяется на `key: <новое>`; отступ и
   исходный EOL строки сохраняются; комментарии к значению: если значение фактически не
   изменилось — комментарий остаётся; при изменении — комментарий из edit (`reason`),
   иначе комментарий снимается (мутация делала новый смысл).
3. **null-политика.** Существующая орфография (`null` vs `~`) на нетронутых полях
   сохраняется; значение, записанное правкой, — каноническое `null` (плюс `reason` →
   `null  # reason`, чтобы соблюсти «All fields are mandatory. Not-applicable — null with
   a comment» §3). Расхождение орфографии §3 (`null`) и §3 batch (`~`) — см. ОВ-8.
4. **Кавычки.** Значения со спецсимволами (начинается с `[`/`{`, содержит ` #`,
   `: `, кавычку, оканчивается пробелом) — в одинарных кавычках (внутри `'` удваивается);
   исходный стиль кавычек нетронутых значений сохраняется.
5. **Числа** — `String(n)` без переформатирования; булевых и дат-объектов в схемах нет.
6. **Вставка элемента списка** — по образцу первого существующего элемента (отступ `-` и
   поля), иначе конвенция доков: `-` на 2 пробела, поля на 4; порядок полей нового
   элемента — порядок дескриптора, неизвестные поля — в конце. Удаление элемента —
   целиком диапазон его строк.
7. **Свежая запись (`canonical: true`)** — отсутствующие по дескриптору поля вставляются
   в каноническом порядке §3/§3-batch/§11, null-поля — с `reason` из edits; используется
   этапом 1 при создании state.yaml.
8. **BOM/encoding**: чтение — UTF-8, ведущий U+FEFF срезается; запись — UTF-8 без BOM.
9. **Неизвестные ключи**: сохраняются позиционно; не валидируются, в data не попадают.

## 5. Правила толерантного парсинга (перечень с примерами)

Подмножество: скаляры, вложенные map-мапы глубиной ≤ 2 (`integration:`, `budget:`),
блок-списки плоских карт (`tasks:`, `blockers:`, `items:`), инлайновые списки
(`depends_on: [T3]`, `requires: []`), кавыченные скаляры. Всё прочее — отказ
(`ScriptError('malformed')`), кроме «неизвестной строки» (п.9).

| № | Случай | Пример строки | Поведение |
|---|---|---|---|
| 1 | Комментарий в значении (требование §3 «null с комментарием») | `paused_from: null  # не на паузе` | значение `null`, комментарий сохранён в Field; round-trip его возвращает |
| 2 | Комментарий-документация к значению | `status: RUNNING  # RUNNING\|GATE\|null` | значение `RUNNING`; комментарий хранится, переживает правку другого поля |
| 3 | Многострочные комментарии схемы (две строки `#` после значения), как §3 у `plan_base` | `plan_base: null` + след. `# ...` | строки комментариев — passthrough; значение `null` |
| 4 | Отсутствующее поле | state.yaml без `plan_base` | data → `null` (§3: «Absent in older cycle files — read as null») |
| 5 | Отсутствующий блок | без `blockers:` / `budget:` | data → `[]` / map из null-полей |
| 6 | `~` орфография | `plan_id: ~` (batch-schema §3) | как `null`; round-trip сохраняет `~` на нетронутой строке |
| 7 | Числовые coerse | `session: 2`, `iteration: 2` | `Number` при `/^\d+$/` (без ведущего нуля); `session: 09` → строка `'09'` + flag? нет — строка как есть |
| 8 | Неизвестный ключ | `custom_note: привет` | data не содержит; serialize сохраняет байт-в-байт |
| 9 | Неизвестная структура | незнакомая вложенность глубины 3 | внутри известного поля — отказ `nested_too_deep`; на верхнем уровне между полями — passthrough строк |
| 10 | Пустые строки | между `budget:` и `tasks:` | passthrough; в validate журнала — не дефект (учёт `empty_lines`) |
| 11 | `version: 1` с комментарием | `version: 1  # schema` | ок, `version: 1` |
| 12 | Неизвестная схема-версия | `version: 2` | отказ `version_unknown` (malformed, код 4) |
| 13 | Отсутствие версии | state/batch без `version:` | отказ `version_missing` (дискриминатор формата, не рядовое поле); микро-state не требует версии |
| 14 | Дубли ключа | два `status:` | отказ `duplicate_key` (двусмысленность не толерируем; ОВ-3) |
| 15 | Tab в отступе | `\tstatus: RUNNING` | отказ `bad_indent` (yaml-запрет) |
| 16 | Block scalar | `statement: \|` | отказ `unsupported_block_scalar` (с именем ключа; ОВ-2) |
| 17 | Незакрытая кавычка | `title: "x` | отказ `unterminated_quote` |
| 18 | Инлайновый список | `depends_on: [T3, T2]`, `resets: []` | массивы; пустой → `[]` |
| 19 | Значение с двоеточием в середине | `source: file:C:\\x\\s.txt` | скаляр целиком (разделитель ключа — первый `: `) |
| 20 | CRLF/LF mixed | файл со смешанными EOL | каждая RawLine хранит свой EOL; записи правок — EOL соседа |
| 21 | BOM | `\uFEFFversion: 1` | срез на чтении; round-trip байт-в-байт без BOM (запись) |
| 22 | Журнал, detail с `\|` | `12 \| … \| T1 \| TRANSITION \| REVIEW→REWORK \| iter=2 \| reason: …` | первые 4 поля, остаток — detail целиком |
| 23 | Журнал, минутная точность ts | `…T12:30Z` (пример §4 стр.1) | разбирается; `ts_canonical: false` (не дефект истории; дефект только новых записей) |
| 24 | Журнал, offset/не-Z | `…T12:30:00+03:00` | `ts_canonical: false` + flag `ts_non_canonical` (§4 протокольный дефект) |
| 25 | Повреждённая строка журнала | `12 \| 2026 \| T1` | `damaged[]` с line_no + raw; validate продолжает, lastEventId по валидному хвосту |
| 26 | Неизвестное событие | `… \| MY_EVENT \| -` | flag `unknown_event` (строка не повреждена); format() с неизвестным событием — отказ |

Прецедент точного толерантного парсинга: `parseStatePaths` в `dev-loop-fs.mjs` (regex на
`^\s+- id:` / `worktree: null|~`) — конвенции «одного JSON-строки», `refuse`,
`assertId`, `isEntryPoint` (junction-safe CLI) сохраняются для будущих этапов.

## 6. Правки канонических доков

**Решение: ни один канонический док не меняется.** Обоснование:

1. Этап 0 не создаёт требуемого от агента поведения: lib-модули не вызываются из команд,
   из инструкций, из ролей — нет ни одного внешнего потребителя; расхождение «два источника
   истины» (Д4) невозможно.
2. Ownership §7 state-schema не меняется: файлы WAL всё ещё пишутся Orchestrator'ом,
   скрипт — его инструмент, а не новый owner. Писать в доках «журнал можно писать скриптом»
   до того, как команда этапа 1 станет канонической, — преждевременная нормализация.
3. Контракт lib-библиотек (сигнатуры §3, толерантность §5) фиксируется в этом плане и
   будет переписан в командные доки атомарно с кодом этапа 1/3/7 — как требует §6
   master-плана.

Допустимая альтернатива (если ревью захочет discoverability): одна информационная строка в
`references/state-schema.md` §4/§8a «структурный парсинг журналов и state-файлов —
`scripts/lib/…` (этапы 1+)» без изменения требований. По умолчанию — не делаем в этапе 0.

Master-план (`dev-loop-scripts-plan.md`) не правится: этапные планы регистрируются по
имени в §8 (`dev-loop-scripts-stage-N.md`).

## 7. Smoke

Запуск: `node scripts/lib/state-io.smoke.mjs`, `node scripts/lib/journal.smoke.mjs`;
вывод как в существующих smoke (`ok/FAIL …`, итог `N passed / M failed`, exit 0/1).
Фикстуры — tmp-каталоги через `smoke-harness.tmpFixture`.

### 7.1 state-io.smoke (фикстуры)

| Случай | Источник формата | Ожидаемо |
|---|---|---|
| Полный канонический state.yaml (все блоки, inline-списки, комментарии схемы) | state-schema §3 | data соответствует примеру §4; round-trip байт-в-байт |
| Полный batch.yaml с `plan_id: ~`, `result: ~`, `requires: []`, `source: builtin-backlog` | batch-schema §3 | null-семантика для `~`; round-trip сохраняет `~` |
| микро-state полный + Planner-вариант (`planner-s1.state.yaml` без attempt/iteration/branch) | agent-contracts §11 | nulls в отсутствующих полях; round-trip |
| Комментарий в значении `null  # причина` | state-schema §3 «null with a comment» | value=null, comment сохранён; правка соседнего поля комментарий не трогает |
| Правка самого null-поля | §3 | `result: a1b2c (base)  # terminal note` |
| Отсутствующие поля/блоки | §3 (planning_ref/plan_base «read as null») | data null/[]; round-trip добавляет только правленные поля |
| Неизвестный ключ/строка | (инцидентный класс) | passthrough, не в data |
| Инлайновые списки `depends_on: [T3]`, `resets: []`, `requires: []` | §3, batch-schema §3 | массивы |
| Мутации WAL-класса: `last_applied_event_id+1`, `status`, `plan_version+1`, `tasks[id=T1].status`, append/remove blocker, вставка задачи, `worktree: null # PENDING` | §5 шаг 5-6, §3 | поле заменено точечно; соседние байты не тронуты (assert по подстрокам) |
| Отказы: tab-отступ, дубль ключа, block scalar `statement: \|`, незакрытая кавычка, `version: 2`, без `version:`, глубина 4 | §5.10-16 | ScriptError('malformed') c точным reason |
| Свежая запись `canonical: true` | §3 порядок полей | валидный полный state.yaml, null-поля с reason-комментариями |
| CRLF-фикстура (все строки `\r\n`) | — | round-trip байт-в-байт; правка сохраняет `\r\n` соседей |
| BOM-фикстура | §5.21 | парсится; запись без BOM |

### 7.2 journal.smoke (фикстуры)

| Случай | Источник формата | Ожидаемо |
|---|---|---|
| 7 строк-примеров §4 verbatim (detail с `\|`, минутный ts) | state-schema §4 | parse всех; validateLog ok=true; lastEventId=17 |
| Канонические секунды vs минуты vs `+03:00` vs без ` \| `-полей | §4 Timestamp protocol | `ts_canonical` соответственно; offset → flag |
| loop-log: LOOP_STARTED + BATCH_STARTED/BATCH_COMPLETED | §8a, batch-schema §8 | parse; закрытый LOOP_EVENTS |
| Повреждённые строки в середине журнала | §4 («не переписывается — компенсирующее событие») | damaged[] c line_no; validate не бросает; lastEventId по хвосту |
| Пустые строки/трейлинг \n | §4 | не дефект; empty_lines учтён |
| nextEventId: `(42, log≤42) → 43`; `(42, log=43) → refused 'id_taken'`; `strict_uniqueness=false → 43`; last_applied=41, log max=42 (orphan) → не отказ | §5 шаг 5, §6 п.4 | по правилам §3.3 |
| formatLogLine: неизвестное event, пустой subject, не-id subject, detail с `\n', id NaN | §4 | malformed с точным reason; корректный вызов → строка байт-в-байт равна примерам |
| appendLine: дописывание в существующий log.md / создание / CRLF-предпоследняя строка | §4Append mechanics | старые байты не изменились; новая строка на новой строке |
| eventIdIsTaken на грани (пробелы, `\r`) | — | строго по строке |

### 7.3 arg-surface (контракты аргументов)

CLI в этапе 0 нет, поэтому arg-surface — контракт lib-аргументов (полный CLI arg-surface
по паттерну `dev-loop-fs.smoke.mjs` — вход этапа 1, не этапа 0):

- каждый exported-функции: не-строка/не-число там, где ожидается примитив → ScriptError
  ('malformed'/'refused') с машинным reason, без исключений-неизвестных типов;
- `editDoc`: неизвестная op, список вместо скаляра, `path` в несуществующее поле,
  remove по несуществующему id → `'refused', 'no_target'`; правка по пустому doc
  без `canonical` → отказ с подсказкой;
- `nextEventId` без `log`-текста но с `strict_uniqueness` → отказ `log_required`;
- `appendLine`: путь-каталог / недоступный файл → `'failure'` (мимикрия под fs-ошибку не
  глотается);
- smoke-harness сам: `check` копит счётчики; `process.exit(1)` при failures (проверяется
  через запуск обоих smoke подпроцессом в одном из них — один общий self-test).

## 8. DoD

1. `node scripts/lib/state-io.smoke.mjs` и `node scripts/lib/journal.smoke.mjs` — exit 0,
   0 failures; в отчёте перечислены все фикстуры §7.
2. Существующие smoke зелёные непочатые: `node scripts/dev-loop-fs.smoke.mjs`,
   `node scripts/watchdog.smoke.mjs` — exit 0; diff по `scripts/` не показывает изменений
   в старых файлах.
3. Round-trip-гарантия покрыта явным тестом: байт-в-байт для всех «удачных» фикстур §7.1,
   включая CRLF, BOM, `~`, комментарии, неизвестные ключи.
4. Толерантные чтения трёх видов файлов (state/batch/micro) и отказы §5 покрыты; каждый
   отказ имеет машинный reason и маппинг `exitCodeOf` (0/2/3/4).
5. Прикладной API journal (§3.3) достаточен для сборки `dev-loop-wal.mjs append|check`
   этапа 1 без правки journal.mjs (проверка: эскиз вызовов в отчёте этапа, код этапа 1
   не пишется в этапе 0).
6. node stdlib only: в новых файлах нет импортов вне `node:*`; запускаются на node,
   на котором уже гоняются существующие smoke.
7. Стиль и конвенции совпадают с `dev-loop-fs.mjs` (export-функции, no-class кроме ошибок,
   ESM, шапка-комментарий с контракт-ссылкой).
8. Отчёт этапа: состав фикстур, решение по ОВ (§9), план правок доков этапа 1 (док-правки
   откладываются на этап 1 согласно §6).
9. Master-план §5 строка «0. Foundation» закрыта; `docs/plans/dev-loop-scripts-stage-0.md`
   — актуальное состояние (status: approved по факту приемки).

## 9. Риски и открытые вопросы

**Риски**

- **Р1 (главный, Д2)**: парсер расходится с реальными файлами. Гашение: до фиксации
  фикстур собрать 3-5 реальных сэмплов (`state.yaml`, `batch.yaml`, микро-state, `log.md`)
  из запущенных проектов — smoke-«реальные» фиксируют фактические форматы (мастер-риск 1).
- **Р2**: блок-скаляры (`statement: |` в batch.yaml при инлайновом statement) — редкий,
  но легальный способ записать длинный текст; отказ кода 4 у читателя — безопаснее тихого
  mis-read, но может блокировать чтение реального файла. Гашение: сэмплы (Р1); при
  подтверждении использования — решение «passthrough + data=null + flag», не новое
  подмножество.
- **Р3**: комментарии в значениях могут быть не только у null-полей (`# причина` у
  непустых) — политика §4.2 (сохранение при неизменном значении) должна быть проверена
  на сэмплах Р1.
- **Р4**: PowerShell `Add-Content` (предписанный §4 writer) не в UTF-8 по умолчанию на
  PS 5.1 — нестандартные байты в комментарии. Не блокирует этап 0 (чтение UTF-8); правка
  инструкций writer'а — этап 1.
- **Р5**: дубли ключей и странность hand-edited файлов — отказ вместо толерантности
  безопаснее для WAL, но может быть «первым встреченным» сбоем. Гашение: refusal-коды
  детальны; маршрут stage-1 `check` — RECOVERY (док-правка этапа 1).

**Открытые вопросы (с решением по умолчанию; окончательное решение — с ревью)**

- **ОВ-1.** Реальные сэмплы: где эталонные state.yaml/batch.yaml живых проектов сейчас?
  Нужны до фризе фикстур (шаг 2 §10).
- **ОВ-2 (→Р2).** Есть ли block scalars в реальных файлах? По умолчанию — отказ.
- **ОВ-3.** Дубли ключей: отказ (решение по умолчанию) или «последний побеждает»?
- **ОВ-4.** `version:` отсутствует — отказ `version_missing` (по умолчанию) или
  толерантное чтение как версии 1 (прецедент «absent in older files» у `planning_ref §3`
  затрагивает только данные, не дискриминатор)?
- **ОВ-5.** Численные значения с ведущим нулём (`session: 09`): строка как есть (по
  умолчанию) или отказ?
- **ОВ-6 (этап 1).** Аллокация event_id после компенсирующего ROLLBACK: log остаётся с
  orphan-id ≥ last_applied+1 — правило §5 «+1» формально даёт дубликат. Примитив
  `nextEventId(strict_uniqueness)` этапа 0 оставляет решение этапу 1 (док-правка §5/§6
  state-schema, атомарно с `dev-loop-wal.mjs`).
- **ОВ-7 (этап 1).** Закрыт ли список событий log.md навечно (`LOG_EVENTS`): default
  validator — закрытый, option `allowUnknown` не делаем в этапе 0 — валидатор возвращает
  flag `unknown_event`, политика маршрута — этап 1.
- **ОВ-8.** Канонизация `~` → `null` при мутациях (по умолчанию: нетронутое — сохранить,
  мутация — `null`): подтвердить с ревью, т.к. §3 и §3 batch-schema пишут по-разному.
- **ОВ-9 (этап 1).** Начальное значение `last_applied_event_id` (0 или 1) при создании
  цикла — неэтап 0; влияет только на `nextEventId`.
- **ОВ-10 (вне этапа).** Механизм синка `.agents` (мастер-риск 5) — не подтверждён.

## 10. Порядок реализации

Каждый шаг заканчивается зелёным поднабором smoke (частично наполненным) — верификация
не откладывается на конец.

1. **`errors.mjs` + каркас `smoke-harness.mjs`** (без IO-части). Верификация: оба новых
   smoke стартуют с self-test каркаса (check/счётчик/exit-код) — `journal.smoke` уже
   гоняет harness-подпроцесс (§7.3).
2. **Сбор сэмплов реальных файлов (ОВ-1/ОВ-2)** — не код: запрошенные у пользователя
   пути к живым `.execution/` (или фиксация «сэмплов нет, формат по докам»). Влияет на
   фризе фикстур шага 5, не на сигнатуры.
3. **`state-io.mjs`: сканер + verbatim-модель + `serializeDoc`.** Round-trip-фикстуры
   §7.1 (канонические/`~`/комментарии/CRLF/BOM/неизвестные). Критерий: байт-в-байт.
4. **`state-io.mjs`: тихпированные чтения трёх kind + `version` + толерантные правила §5.**
   Фикстуры чтения и отказов; `exitCodeOf`-маппинг каждого отказа.
5. **`state-io.mjs`: движок правок (`editDoc`).** Мутационные и отказные фикстуры §7.1;
   каноническая свежая запись.
6. **`journal.mjs`: parse/validate/format** (обе формата, закрытые списки, ts-варианты,
   damaged-политика).
7. **`journal.mjs`: id-примитивы + `appendLine`**; файловые фикстуры (дописывание с
   сохранением байтов).
8. **Прогон всего**: оба новых smoke; оба существующих smoke (DoD 2); `node --check`-стиль
   синтаксиса не нужен (импорт уже проверяет); ревью diff'а `scripts/` (только новые файлы).
9. **Отчёт и передача на приемку**: фикстуры, решения по ОВ, готовность API к этапу 1
   (DoD 5), план док-правок этапа 1.

## 11. Приёмка (2026-12-11)

- Статус: approved. Smoke: `state-io` 150/150, `journal` 106/106; регресс
  `dev-loop-fs` 68/68, `watchdog` 10/10.
- Состав: 7 новых файлов под `scripts/lib/`. Дополнительный внутренний
  `yaml-subset.mjs` — split `state-io.mjs` по порогу 1000 строк; публичный API
  не изменён.
- Независимое ревью: PASS после двух fix-раундов. Закрыты F1 (silent truncation
  при whitespace перед `#`), F2 (`|`/`>`), F3 (timestamp range), F4
  (`set-null` канонизация), F5 (EOL соседа), F6 (типы скаляров), F7 (пробелы
  smoke), F8 (старый комментарий при смене значения), F9 (U+2028/U+2029).
- Известные MINOR/INFO, не блокирующие этап 1: N1 (`normalizeReason` пропускает
  U+2028/U+2029), N2 (усиление F8/F9-фикстур), F10 (календарная валидность дня),
  F11 (дискриминирующая mixed-EOL top-level фикстура). Учесть при первом касании
  `state-io`/`journal`.
- Канонические доки этапа 0 не менялись (по §6).
