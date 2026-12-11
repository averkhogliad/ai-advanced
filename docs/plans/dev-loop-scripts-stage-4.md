# План этапа 4 — Report validation (dev-loop-op.mjs: report-check)

- status: approved (2026-12-11)
- date: 2026-12-10
- role: senior-developer, specialization: backend
- master-план: `docs/plans/dev-loop-scripts-plan.md` (этап 4 в таблице §5; решения Д1–Д4; сквозные правила §6)
- план этапа 0: `docs/plans/dev-loop-scripts-stage-0.md` (API lib `errors.mjs`; smoke-каркас `smoke-harness`; конвенции)
- план этапа 1: `docs/plans/dev-loop-scripts-stage-1.md` (прецедент CLI: коды, arg-surface, идентификаторы)

---

## 0. Ключевые решения (обзор для ревью)

1. **Скрипт — `scripts/dev-loop-op.mjs`**, а не отдельный `dev-loop-report.mjs`: master §5
   строка этапа 4 прямо называет `dev-loop-op.mjs: report-check`, Д1 фиксирует «три
   новых входных скрипта» (wal/op/batch+report в этапах 5/7 — не четвёртый CLI-файл).
   Этап 4 создаёт файл с единственной командой `report-check`; этап 2 расширяет
   `COMMANDS` (`transition`, `dispatch-*`) без ломки каркаса — прецедент: один
   `dev-loop-fs.mjs` вмещает и read-only (`liveness-check`), и мутации.
2. **Идентификаторы, не пути** (Д3): `--repo --plan --role --task --iteration`;
   `--file` отклонён (см. §2). `--stem` отклонён: stem кодирует роль неявно и даёт
   неоднозначное имя для `integration.md`/`reset-rN`; роль задаётся явно флагом `--role`.
3. **Коды выхода: 0 = проверка выполнена**, включая `valid:false` и отсутствие файла —
   вердикт это данные для маршрутизации, а не отказ (прецедент `check`/`liveness-check`
   этапа 1 и dev-loop-fs). Отказ (2) — только аргументный уровень («отказ» ≠ «провал»
   валидации); 3 — fs-сбой чтения; 4 — не возникает (резерв маппинга `exitCodeOf`).
4. **state.yaml не читается.** Консистентность против state-файлов: терминальный
   статус микростейта — guard этапа 3; маршрутизация и её guards — этап 2; из
   «consistency против state» этап 4 берёт только детерминируемые внутри отчёта
   противоречия (attempt/gate_round/iteration против имени файла, task против
   `--task`). Причина: на момент проверки состояние ещё не маршрутизировано
   (STEP_02), и повторное чтение state добавляет зависимость без проверочного
   выигрыша (§9, ОВ-Г1/Г2).
5. **Трёхуровневая жёсткость**: обязательные `key: value`-поля и секции — hard;
   bullet-метки с машиночитаемой семантикой (rule 5, enum'ы Reset) — hard;
   прозаические label-items — advisory (`not_verified[]`), чтобы не блокировать
   валидную работу ложными срабатываниями markdown-вариативности (Р1/ОВ-Г2).

## 1. Цель и границы

**Цель.** Presence/consistency обязательных полей `## Report` проверки кодом вместо
чтения моделью: для каждой роли контрактов §4–§10 `agent-contracts.md` — наличие
обязательных полей/секций, синтаксис строк `ключ: значение`, значения enum,
условные(Blocker-секции, rule-5 evidence) — в одну JSON-строку потребления
Orchestrator'ом. Замещает ручную проверку обязанности 8 Orchestrator'а. Read-only:
ни state, ни журналы, ни сам отчёт не мутируются.

**Входит:**

- `scripts/lib/report-parse.mjs` — чистый (CLI-agnostic) сканер markdown-отчёта и
  валидаторы по ролям (§3): секции, поля, enum'ы, Blocker, rule-5, consistency.
- `scripts/dev-loop-op.mjs` — CLI, команда `report-check` (§2).
- `scripts/lib/report-parse.smoke.mjs`, `scripts/dev-loop-op.smoke.mjs` — смоук (§6).
- Правки канонических доков, атомарные с кодом (§5).

**НЕ входит (якорь на этап):**

- **Техническая оценка evidence** — rule 10: остаётся LLM. Код проверяет только
  structural presence/consistency: тройка `buildEvidence`/`buildExitCode`+команда —
  код сверяет первые два машиночитаемых токена; *команда* и её адекватность,
  правдивость маркера, полнота «per item, status of each» — за Orchestrator'ом.
- **Severity-оценка** (§2 agent-contracts): содержимое таблиц Remarks (парсинг
  колонок, подсчёт BLOCKING) не валидируется — только наличие секции Remarks.
- **Маршрутизация** — этап 2 (таблицы переходов, routing blockers, STEP-таблицы);
  report-check только поставляет структурированный вердикт.
- **Session-файлы** (`*-s<seq>.progress.md`, микро-стейт): терминальный-
  статус-guard «state file terminal без отчёт-файла» (§11 rule 8) — этап 3
  (terminal-guard в `dev-loop-note.mjs`). `--status-expected` в этапе 4 не
  вводится; liveness-механика (`dev-loop-fs liveness-check`) не дублируется:
  report-check работает только с существующим файлом отчёта (§2).
- **Planner-отчёты**: plan.md — «authoritative output», без `## Report`
  (§4–§10 покрывают 6 ролей: coder|reviewer|qa|gate-reviewer|integration|reset);
  чеклист §13 — вне этапа.
- **WAL/events**: report-check не пишет событий и не двигает state; запись
  `BLOCKER_REPORTED`, движение blockers[] в `state.yaml` — существующие команды
  этапа 1 (`apply-state`) по решению Orchestrator'а.
- **Git-сторона** (`verdict: pass` precondition STEP_05) — не меняется в этапе 4;
  `integration-check` — этап 6.

**Принципы (master §6):** node stdlib only; стиль `dev-loop-fs.mjs`
(dispatch/`run`, `assertId`, одна JSON-строка stdout во всех случаях);
идентификаторы вместо путей до управляемых файлов; коды 0/2/3/4; smoke на каждый
контракт роли (§4–§10).

## 2. CLI: `report-check`

### 2.1 Выбор файла скрипта

`dev-loop-op.mjs` vs отдельный `dev-loop-report.mjs`:

| Критерий | `dev-loop-op.mjs` (выбрано) | `dev-loop-report.mjs` |
|---|---|---|
| Master §5 этапа 4 | прямо предписан | требует расхождения с мастером |
| Д1 «три входных скрипта» | соблюдено | четвёртый entry-файл |
| Стык с этапом 2 | каркас переиспользуется, `COMMANDS` расширяется | дублирование каркаса arg-parse |
| Прецедент | `dev-loop-fs`: read-only + мутации в одном скрипте | — |

Этап 4 создаёт файл (этап 2 пока «в подготовке» и не владеет им); каркас
arg-parse/dispatch/run — по образцу `dev-loop-fs.mjs` (строки 852–928), чтобы эталон
расширения этапом 2 существовал уже в этапе 4. Риск стыковки — Р4.

### 2.2 Сигнатура

```text
node scripts/dev-loop-op.mjs report-check
     --repo <path>                      # cwd по умолчанию; git rev-parse --show-toplevel (как dev-loop-fs)
     --plan <id>                        # assertId
     --role coder|reviewer|qa|gate-reviewer|integration|reset
     [--task <id>]                      # по ролям: coder/reviewer/integration/reset
     [--iteration <n>]                  # по ролям: coder/reviewer/qa/gate-reviewer/reset (r<N>)
```

Строгая ролевая матрица флагов (расхождение с глобальными FLAGS у dev-loop-fs —
умышленно: путь отчёта строится ровно из них, лишний/недостающий флаг — ошибка
оператора; смоук arg-surface фиксирует):

| role | обязательные | запрещённые | файл |
|---|---|---|---|
| coder | plan, task, iteration | — | `.execution/<plan>/tasks/<task>/coder-r<N>.md` |
| reviewer | plan, task, iteration | — | `.execution/<plan>/tasks/<task>/reviewer-r<N>.md` |
| qa | plan, iteration | task | `.execution/<plan>/gate/qa-r<N>.md` |
| gate-reviewer | plan, iteration | task | `.execution/<plan>/gate/reviewer-r<N>.md` |
| integration | plan, task | iteration | `.execution/<plan>/tasks/<task>/integration.md` |
| reset | plan, task, iteration | — | `.execution/<plan>/tasks/<task>/reset-r<N>.md` |

- `execution_dir = <repo>/.execution/<plan>` — без чтения state.yaml (прецедент
  `executionDir()` и fs-check, который assert'ит ровно это значение; «исключение
  «пути не принимаем»» — как у этапа 3: пути до управляемых файлов строит скрипт
  внутри execution-зоны).
- `--file`/`--path`/`--stem` — отклонены: произвольный путь ломает Д3
  (зоны SKILL.md §1.1: чтение вне управляемой зоны), stem дублирует роль,
  `--task`+`--iteration` однозначнее для reset/integration. Любой вне-форматный
  флаг → 2 `unknown_argument` с каноническим текстом filesystem-paths-never-accepted.
- Никаких обращений к liveness/dispatch: присутствие отчёт-файла уже даёт
  `liveness-check` (`report_present`); report-check — следующий шаг, содержимое.

### 2.3 Коды выхода

| Код | Смысл | `reason` |
|---|---|---|
| 0 | проверка выполнена (читаемый или отсутствующий файл; `valid` true/false) | — (вердикт в JSON) |
| 2 | отказ: команда/флаги/идентификаторы | `unknown_command`, `unknown_argument` (в т.ч. пути), `missing_argument`, `bad_id`, `bad_role`, `bad_iteration`, `flag_mismatch` (флаг не из ролевой матрицы) |
| 3 | fs/IO-сбой чтения (путь занимает не файл, права) — проверка не выполнена | `read_failed`, `error` |
| 4 | не возникает в этапе 4 (резерв; маппинг `exitCodeOf` из lib применяется униформно) | — |

- **0 при `valid:false` — осознанно.** «Отказ» по Д3 = «ничего не изменено»; здесь
  нет изменяемого объекта вовсе, а проваленные поля — это результат проверки,
  потребляемый маршрутизацией. Прецеденты: `check` (этап 1, verdict в JSON при
  inconsistent), `liveness-check` (вердикты `stale`/`missing_first_beat` при exit 0).
  Отсутствие файла → `{present:false,...}`, exit 0: файл решает, не уведомление —
  маршрутизацию «нет отчёта» ведёт state-machine §5.2/liveness, а не report-check.
- Файл-каталог (EISDIR), EPERM и прочие fs-исключения чтения → 3 `read_failed`
  (проверка невозможна в принципе — это failure, не вердикт).
- `--dry-run` не вводится: read-only команда не имеет мутантного варианта
  (смоук фиксирует, что флаг отклоняется как `unknown_argument`).

## 3. Матрица проверок по ролям (§4–§10 agent-contracts)

### 3.0 Модель жёсткости и парсер

- Сканер: строки; **fence-aware** (текст внутри ``` / ~~~ не порождает заголовков —
  отчёты цитируют шаблоны); заголовки `^#{1,6}\s`; секция `## Report` — от заголовка
  до следующего заголовка уровня ≤ 2 или EOF (конец файла). Вариант `##  Report`
  (лишние пробелы) → толерантно + `quirks[]`; отсутствие `## Report` → `missing[]`.
- Поля отчёта: только в шапке секции (до первого `###`): `^\s*([a-z][a-z_]*)\s*:\s*(.+?)\s*$`.
  Незнакомые ключи → parsed в `quirks[]` (не invalid: rule 8 запрещает пропускать
  поля, не добавлять); значения в `` ` ``/кавычках → сняты + `quirks[]`; регистр
  enum'ов проверяется как есть (`Done` ≠ `done` → `invalid_values[]`).
- Секции: соответствие case-insensitive по имени; `### Blocker (if blocked)` —
  распознаётся префиксом `Blocker` (+quirk).
- Три уровня:
  1. **fields/sections hard** → `missing[]` (rule 2/8: «Mandatory fields are not skipped»).
  2. **машиночитаемые label-items** (rule-5 маркеры; bullet-enum Reset) → hard
     (`missing[]`/`invalid_values[]`).
  3. **прозаические label-items** (Requirements, Acceptance criteria, Quality, ...)
     → advisory `not_verified[]` (kind `item_missing`): полнота «per item» —
     суждение LLM (rule 10); усиление — ОВ-Г2.
- Значения `N/A` у опциональных полей/тел секций — легальны (rule 2); `N/A` без
  последующего текста-причины у rule-5 маркеров → `not_verified[]` (kind
  `na_without_reason`, advisory).
- Правило 6 (partial не предъявляется как complete) механически проверяемо только
  по следам: rule-5 (claims без evidence), presence секций, куда unmet items
  обязаны попасть (Deviations/Risks — hard). Семантическая полнота — LLM.

### 3.1 coder — §4 (`coder-r<N>.md`)

```text
fields    status: done|failed|blocked                     [hard; enum]
          attempt: r<N>                                   [hard; формат ^r\d+$; ≠ --iteration → consistency]
title     '# <ID> coder r<N>'                             [hard presence: строка …r<N> на 1-м уровне;
                                                           не-канонический текст → quirks]
sections  What was implemented | Verified | Changes |     [hard]
          Deviations from task.md | Risks and assumptions
rule5     Verified.Tests, Verified.Checks                 [hard-класс]
          bullet: `buildExitCode: <int>` + `buildEvidence: <verbatim>` — ко-обязательны
          status:done без обоих или без метки → not_verified 'no_evidence_claim' → valid:false
          status:failed/blocked — отсутствие → not_verified (не invalid)
blocker   required iff status:blocked (§4 шаблон)
          отсутствует при blocked → missing[] {section: Blocker}
          при done/failed присутствует → parsed в blockers[] (толерантно, ОВ-Г5)
```

### 3.2 reviewer — §5 (`reviewer-r<N>.md`)

```text
fields    verdict: pass|rework|blocked                    [hard; enum]
          task: <ID>                                      [hard; ≠ --task → consistency]
          attempt: r<N>                                   [hard; ≠ r<N> файла → consistency]
sections  Checked | Remarks                               [hard]
labels    Requirements, Acceptance criteria, Quality, Tests — advisory (not_verified)
blocker   required iff verdict:blocked; enum как §3.5
rule5     нет (в шаблоне Reviewer evidence-токенов нет)
```

### 3.3 qa — §6 (`gate/qa-r<N>.md`)

```text
fields    verdict: pass|fail                              [hard; enum]
          gate_round: <int>                               [hard; целое ≥ 1; ≠ r<N> файла → consistency]
sections  Checked | Remarks                               [hard]
labels    Task-statement acceptance criteria, Usage scenarios, Integration behavior — advisory
rule5     Checked.Regressions                             [hard-класс]
          verdict:pass без маркера/пары → not_verified 'no_evidence_claim' → valid:false
blocker   в шаблоне нет; присутствует → parsed (толерантно)
```

### 3.4 gate-reviewer — §7 (`gate/reviewer-r<N>.md`)

```text
fields    verdict: pass|fail                              [hard; enum]
          task/attempt — опциональны (ОВ-Г4: шаблон §7 перечисляет только
          verdict + Checked + Remarks; если есть — parsed без валидации значений)
sections  Checked | Remarks                               [hard]
rule5     нет
```

### 3.5 Blocker-секция (§10 unified; условная по §4/§5/§8)

```text
required when: coder status:blocked | reviewer verdict:blocked | integration status:unresolved
subfields      category: IMPLEMENTATION|REVIEW|PLAN|EXTERNAL  [union §10; вне union → invalid_values]
               description: непусто ('-' = пусто → invalid_values 'empty_value')
               evidence: непусто (пусто → invalid_values 'empty_value')
category отсутствует → missing[]; enum-мусор → invalid_values[]
```

Полномочного «кто ставит категорию» код НЕ решает (rule 9 — репортёр; маршрутизация —
этап 2); код проверяет только синтаксис/enum/наполнение. Ролевые подмножества
шаблонов (§4/§5/§8 — `PLAN | EXTERNAL`) не сужают валидацию (union §10 шире:
IMPLEMENTATION/REVIEW легальны для route-to-Coder) — выбор толерантности, ОВ-Г3.

### 3.6 integration — §8 (`integration.md`, multi-section)

```text
per-Report  status: resolved|unresolved          [hard; enum]
            task: <ID>                           [hard; ≠ --task → consistency]
sections    Conflict                             [hard]
            Resolution                           [iff resolved; presence при unresolved → consistency]
            Verified                             [hard]
            Blocker                              [iff unresolved; иначе parsed толерантно]
rule5       Verified.Tests                       [hard-класс; success claim = resolved]
multi       ## Report в файле НЕСКОЛЬКО легально (§8: re-entries как новые секции);
            валидируются ВСЕ; report_count ≥ 1; valid = все секции valid;
            каждый элемент массивов несёт `report: <1-based index>` + `line`
```

### 3.7 reset — §9 (`reset-r<N>.md`)

```text
fields    task: <ID>                                      [hard; ≠ --task → consistency]
          iteration: <int>                                [hard; ≠ r<N> файла → consistency]
          reset_number: 1|2                               [hard; enum]
sections  Analysis of failures | New approach | Authority [hard]
bullets   New approach.Change: approach|decomposition|executor specialization  [hard enum]
          Authority: Within Planner authority ∈ yes|no                          [hard enum]
          Authority: Requires a task-statement change ∈ yes|no                  [hard enum]
consistency(advisory, context) Requires-change:yes → 'plan_blocker_required'
          (эскалация PLAN — решение Orchestrator'а, state-machine §6)
rule5     нет
```

Примечания к матрице: для **rule-6** в матрице закрывается только механический
след (§3.0); категория/оценка BLOCKING в таблицах Remarks — LLM; повторное имя
label (две строки `- Tests:`) → первый значимый, остальные `quirks[]`;
многострочные продолжения bullet (перенос) — маркеры/enum ищутся в тексте item'а
включая строки-продолжения до следующего bullet/заголовка.

## 4. Выходной JSON

Единственная строка stdout во всех случаях (0/2/3); в отказах —
`{"ok":false,"reason","detail"}` (паттерн dev-loop-fs). Успешный вызов:

```json
{
  "ok": true, "command": "report-check", "plan": "p1", "role": "reviewer",
  "file": ".execution/p1/tasks/T1/reviewer-r1.md",
  "present": true, "report_count": 1, "report_line": 3,
  "valid": false,
  "fields": {"verdict": "pass", "task": "T1", "attempt": "r2"},
  "missing": [
    {"kind": "field", "name": "verdict", "line": null, "report": 1},
    {"kind": "section", "name": "Blocker", "line": null, "report": 1}
  ],
  "invalid_values": [
    {"field": "verdict", "value": "PASS", "allow": ["pass", "rework", "blocked"], "line": 4, "report": 1}
  ],
  "consistency": [
    {"kind": "attempt_mismatch", "detail": "attempt r2 != file r1", "line": 5, "report": 1},
    {"kind": "task_mismatch", "detail": "task T2 != --task T1", "line": 6, "report": 1}
  ],
  "blockers": [
    {"category": "PLAN", "description": "…", "evidence": "…", "line": 30, "report": 1}
  ],
  "evidence": [
    {"section": "Verified", "label": "Tests", "buildExitCode": "0",
     "buildEvidence": "BUILD SUCCESSFUL", "line": 12, "report": 1}
  ],
  "not_verified": [
    {"kind": "no_evidence_claim", "label": "Tests", "detail": "- Tests: all green", "line": 11, "report": 1},
    {"kind": "item_missing", "label": "Quality", "line": null, "report": 1},
    {"kind": "na", "label": "Checks", "line": 13, "report": 1},
    {"kind": "na_without_reason", "label": "Checks", "line": 13, "report": 1}
  ],
  "quirks": [
    {"kind": "backticked_value", "field": "attempt", "line": 5, "report": 1},
    {"kind": "blocker_heading_variant", "value": "### Blocker (if blocked)", "line": 29, "report": 1}
  ]
}
```

Поле `valid` исчерпывающе: `present && report_count ≥ 1 && для всех секций:
missing = ∅ && invalid_values = ∅ && consistency = ∅ && нет not_verified с kind
'no_evidence_claim'`. Отсутствие файла:

```json
{"ok": true, "command": "report-check", "plan": "p1", "role": "coder",
 "file": ".execution/p1/tasks/T1/coder-r2.md", "present": false, "report_count": 0,
 "valid": false, "missing": [{"kind": "file", "name": "report", "line": null}]}
```

### 4.1 Потребление Orchestrator'ом (и будущим этапом 2)

| Потребитель | Что берёт | Действие |
|---|---|---|
| STEP_02 (Coder) | `valid`, `fields.status`, `consistency` | маршрутизация классификации — только при `valid:true`; `valid:false` → дефикс rule 10: recorded not verified, маршрут блокера (решение ОВ-Г1; default — к пользователю, §5) |
| STEP_03 (Reviewer) | `valid`, `fields.verdict`, `blockers[].category` | `valid:true` → таблица переходов по вердикту; `valid:false` → маршрут ОВ-Г1 |
| STEP_08 (Gate) | `valid` × qa + gate-reviewer, `fields.verdict` × 2 | «both pass → STEP_09» выполняется только на `valid:true` у обоих |
| STEP_06 (blocker routing) | `blockers[]` | перенос в `state.yaml` `blockers` + `BLOCKER_REPORTED` через `dev-loop-wal apply-state` (этап 1), категория — из отчёта |
| duty 8 (orchestrator.md) | весь JSON | замена ручного чтения отчёта; `file` — для `verdict_ref`/лога |
| liveness-check | — | не пересекается: `verdict:done` = файл на месте; report-check = его содержимое |

## 5. Правки канонических доков (атомарно с кодом, Д4)

| Файл | Раздел | Суть правки |
|---|---|---|
| `references/agent-contracts.md` | §1, rule 10 | Механика: presence/consistency полей выполняет `scripts/dev-loop-op.mjs report-check` (одна JSON-строка: `valid`, `missing[]`, `invalid_values[]`, `consistency[]`, `not_verified[]`, `blockers[]`); требование НЕ меняется — Orchestrator по-прежнему consume'ит результат, technical validity не оценивается; `valid:false` → recorded not verified + блокер-маршрут (решение ОВ-Г1 фиксируется здесь же) |
| `references/agent-contracts.md` | §1, rule 5 | Ссылочная добавка: ко-присутствие buildExitCode/buildEvidence и «not verified»-записи вычисляются `report-check`; «absence of evidence never means success» — без изменений |
| `references/agent-contracts.md` | §7 | Только если ОВ-Г4 подтвердит: явный список полей gate-reviewer (`verdict` обязателен; task/attempt — N/A для gate) — defix неоднозначности «template as in section 5» |
| `workflows/dev-loop.md` | STEP_02 | Перед классификацией любого Coder Report — `report-check` (`--role coder`); классификация 1–3 применяется при `valid:true`; `valid:false`/`present:false` обрабатываются отдельной таблицей строк (rule 10; ОВ-Г1) |
| `workflows/dev-loop.md` | STEP_03 | Вердикты Reviewer используются после `report-check --role reviewer`; ссылка на rule 10 |
| `workflows/dev-loop.md` | STEP_08 | Оба gate-файла проверяются `report-check` (qa / gate-reviewer) до сопоставления вердиктов |
| `roles/orchestrator.md` | Обязанность 8 | Точная команда + потребление JSON + read-only; «technical validity is not assessed» сохраняется; blockers[] → STEP_06/WAL |
| master `dev-loop-scripts-plan.md` | §5a | Статус этапа 4 — по факту приёмки (из «в подготовке») |
| НЕ правится | `state-machine.md` §7.3 | Маршрут invalid-отчётов: таблица категорий закрыта; добавление PROCESS-категории — отдельное согласование (ОВ-Г1), этап 4 таблицу не трогает |
| НЕ правится | `git-lifecycle.md` §4 | Precondition «verdict: pass on file» остаётся файл-основанным; `integration-check` — этап 6 |

«Правка не меняет требование» (master §6): rule 10 предписывает проверку — этап 4
заменяет её исполнение с «модель читает» на «модель вызывает команду и читает
вердикт»; семантика блокер-маршрута не вводится новая — она фиксируется в ОВ-Г1
до правки.

## 6. Smoke

`node scripts/lib/report-parse.smoke.mjs`, `node scripts/dev-loop-op.smoke.mjs`;
вывод как в существующих smoke; фикстуры — tmp-каталоги `smoke-harness.tmpFixture`,
CLI — через `smoke-harness.cli` (spawn + последняя JSON-строка).

### 6.1 lib/report-parse.smoke — парсер и валидаторы фикстур

| № | Сценарий | Источник | Ожидание |
|---|---|---|---|
| A1 | coder happy: все поля+секции, Tests/Checks с полной тройкой, `done` | §4 | valid:true; evidence[] × 2; not_verified ∅ |
| A2 | coder `failed`, rule-5 тройки отсутствуют | §4+rule 5 | valid:true; not_verified `marker_missing` × 2 |
| A3 | `blocked` + Blocker корректный; `blocked` без Blocker | §4/§10 | ok / missing {section: Blocker} |
| A4 | параметризованно: каждое поле отсутствует (status, attempt); каждая секция (×5) | §4 | missing[] точечно, valid:false |
| A5 | enum-мусор: `status: DONE`, `status: in-progress`, `attempt: 2`, `attempt: r` | §4 | invalid_values с allow-списком |
| A6 | rule-5 половинки: buildExitCode без buildEvidence и наоборот (при `done` / при `failed`) | §4 | done → invalid; failed → not_verified |
| A7 | `N/A` Tests с причиной / без причины | rule 2/5 | not_verified 'na' / 'na_without_reason' |
| A8 | reviewer: pass (пустая таблица Remarks), rework, blocked±Blocker, мусорный verdict, task≠--task | §5 | по матрице §3.2 |
| A9 | qa: pass/fail, gate_round missing/не-число/≠файл, pass без Regressions | §6 | no_evidence_claim при pass |
| A10 | gate-reviewer: минимум (verdict only); с task/attempt (parsed) | §7 | valid:true оба |
| A11 | integration: resolved (без Resolution → missing); unresolved w/o Blocker; Blocker без category/evidence; Resolution при unresolved → consistency; 2 re-entry секции — обе valid; одна битая | §8 | per-report attribution |
| A12 | reset: happy; iteration/reset_number мусор; Change enum мусор; Authority yes → context plan_blocker_required | §9 | по матрице §3.7 |
| A13 | формат: `## Report` отсутствует; дубль у reviewer (invalid) vs дубль у integration (легально); `## Report` внутри fenced-блока НЕ считается дублем; `##  Report` → quirk; `### Blocker (if blocked)` → ok+quirk; BOM, CRLF | Р5/Р6 | по §3.0 |
| A14 | Blocker: category вне union; category отсутствует; description/evidence='-'/пусто | §10 | missing/invalid_values |

### 6.2 dev-loop-op.smoke — CLI

| № | Сценарий | Ожидание |
|---|---|---|
| B1 | happy по каждой из 6 ролей (минимальные валидные фикстуры) | exit 0, valid:true, корректный `file` из таблицы §2.2 |
| B2 | файл отсутствует (валидная команда) | exit 0, present:false, valid:false, `missing[].kind=file` |
| B3 | путь-каталог вместо отчёта (EISDIR) | exit 3, read_failed |
| B4 | arg-surface: unknown command/role (`bad_role`), missing обязательного флага, лишний флаг (`flag_mismatch`), `--file`/`--path` → `unknown_argument`, плохие id (`bad_id`), `--iteration` не-число (`bad_iteration`) | exit 2 с точным reason |
| B5 | распределение путей tasks/ vs gate/ для qa|gate-reviewer | как §2.2 |
| B6 | read-only: снапшот каталога execution (байты + mtimes) до/после на всех ролях | идентичен |
| B7 | одна JSON-строка stdout во всех исходах (0/2/3), валидация JSON.parse | — |
| B8 | quirks на CLI-уровне не блокируют (backticked enum, двойной пробел заголовка) | exit 0, valid:true, quirks[] непуст |

### 6.3 Регресс

- Существующие smoke зелёные непочатые: `dev-loop-fs.smoke.mjs`,
  `watchdog.smoke.mjs`, `lib/state-io.smoke.mjs`, `lib/journal.smoke.mjs`,
  `dev-loop-wal.smoke.mjs` (список актуализировать при старте этапа по факту
  принятых этапов; diff `scripts/` — только новые файлы).
- Консистентность слоёв: повтор lib-фикстур (§6.1) через CLI — совпадение
  `valid`/массивов.

## 7. DoD

1. Оба новых smoke — exit 0, 0 failures; в отчёте перечислены A1–A14, B1–B8, §6.3.
2. Существующие smoke зелёные непочатые; diff `scripts/` — только
   `lib/report-parse.mjs`, `lib/report-parse.smoke.mjs`, `dev-loop-op.mjs`,
   `dev-loop-op.smoke.mjs`.
3. Read-only доказано фикстурой B6 (снапшот байтов+mtimes); команда не пишет и не
   создаёт файлов ни в execution-зоне, ни вне (grep по коду: только readFileSync/lstat/stat).
4. Коды 0/2/3/4: проверка (включая `valid:false`, absent, quirks) → 0; отказы
   аргументов → 2; fs-сбой → 3; 4 — не возникает и это зафиксировано; одна
   JSON-строка stdout во всех случаях.
5. Каждый контракт §4–§10 покрыт: happy, каждое обязательное поле missing, битые
   enum, Blocker-кейсы (без категории/с пустым evidence), rule-5 половинки/evidence
   без exit-code, формат `## Report` отсутствует/дублируется (мастер §5 строка этапа 4).
6. JSON-структура §4 полная; потребление Orchestrator'ом/STEP'ами документировано в
   doc-правках §5.
7. Doc-правки §5 применены атомарно; перекрёстная проверка: rule 10 ссылается на
   CLI, STEP_02/03/08 упоминают проверку перед маршрутизацией, обязанность 8
   содержит точный вызов; grep не находит старой формулировки «Orchestrator проверяет
   … (вручную)» без ссылки на команду.
8. node stdlib only; импорты lib только на `lib/errors.mjs`; стиль
   `dev-loop-fs.mjs` (COMMANDS/FLAGS-каркас, dispatch/run, `assertId`).
9. `dev-loop-op.mjs` расширяется этапом 2 без ломки: COMMANDS-каркас и глобальная
   карта флагов отчёта не конфликтуют с планом `transition`/`dispatch-*` (проверка
   в отчёте этапа эскизом сигнатур без кода).
10. Отчёт этапа: состав фикстур, решения ОВ-Г, реестр doc-правок, статус master §5a
    (обновление — после приёмки).

## 8. Риски и открытые вопросы

**Риски**

- **Р1 (главный)**: markdown-вариативность реальных отчётов (таблицы Remarks,
  переносы bullet, bold/escape, вложенные списки) → ложные invalid блокируют
  валидную работу. Гашение: толерантные правила §3.0 + `quirks[]` вместо отказов +
  сбор реальных сэмплов (ОВ-Г7, аналог ОВ-1 этапа 0) до фризе фикстур.
- **Р2**: поля строго в шапке секции (до первого `###`) — повторение шаблона поля
  глубже в секции не поймается как missing (безопаснее: не подменяется секционное
  поле). Гашение: фиксация в §3.0 + Р1-сэмплы.
- **Р3**: case-независимость имён секций vs. регистрозависимые enum'ы значений —
  намеренная асимметрия; проверить на сэмплах.
- **Р4**: `dev-loop-op.mjs` создаётся в этапе 4, а этап 2 (в подготовке) может
  ожидать другой каркас. Гашение: каркас строго по `dev-loop-fs`; DoD 9 фиксирует
  эскизную совместимость; расхождение = маленький рефакторинг каркаса.
- **Р5**: `## Report` внутри fenced-кода цитируемого шаблона — сканер fence-aware;
  остаточный риск nested-фенс (`````` внутри ```).
- **Р6**: BOM/CRLF/EOL-смесь — конвенции этапа 0 (срез BOM на чтении, `\r?\n`);
  отчёты не переписываются, поэтому round-trip-гарантия не требуется.
- **Р7**: маршрут invalid-отчёта ждёт решения ОВ-Г1; до решения doc-правка STEP_02
  не применяется (этап атомарен только с согласованно решённым ОВ).

**Открытые вопросы (решение с ревью; default указан)**

- **ОВ-Г1. Маршрут mechanically-invalid отчёта**: таблица §7.3 закрыта и
  PROCESS-категории не содержит. Default: `valid:false` → recorded not verified +
  блокер к пользователю (EXTERNAL-подобный маршрут, без новой категории);
  кандидат: доп. re-dispatch той же роли для регенерации отчёта (не infra-retry —
  §5.2 говорит о сессии без отчёта). Решение фиксируется в doc-правке rule 10.
- **ОВ-Г2. Усиление прозаических label-items** (Reviewer/QA Checked-items) до hard:
  default advisory (`not_verified[]`), т.к. «per item, status of each» — суждение.
- **ОВ-Г3. Blocker category: union §10 vs ролевые подмножества шаблонов**: default —
  union как hard, сужение не валидируется; опция — align doc'ов.
- **ОВ-Г4. §7 gate-reviewer**: поля task/attempt не названы явно. Default: код
  parsing'а опционален, doc-правка §7 только при подтверждении дефикса.
- **ОВ-Г5. Blocker-секция у немаршрутизируемых статусов** (done/failed с Blocker):
  default толерантно parsed (rule 6 — проблемы перечислять явно), не invalid.
- **ОВ-Г6. Bullet-enum `Change` у Reset**: exact-match vs «начинается с enum-токена»
  (аннотированные значения вида `Change: decomposition (split T1)`): default exact.
- **ОВ-Г7. Сбор реальных сэмплов отчётов** (по каждой роли, 2–5 штук из живых
  `.execution/`) — до фризе фикстур (шаг 1 §9).
- **ОВ-Г8. integration.md**: default — валидировать все `## Report`; опция —
  флаг `--report-index last|<n>` для точечной проверки (не вводится в этапе 4).
- **ОВ-Г9. Код 4 в этапе 4 не возникает** — подтвердить допустимость «резерва»
  без насильно придуманного случая.

## 9. Порядок реализации

Каждый шаг завершается зелёным поднабором смоука (верификация не откладывается).

1. **Сбор сэмплов (ОВ-Г7)** — не код: реальные отчёты по ролям из живых
   `.execution/` (или фиксация «сэмплов нет»). Влияет на фризе фикстур шага 3,
   не на сигнатуры.
2. **`lib/report-parse.mjs`: сканер + поля + секции** (§3.0: fence-aware,
   quirk-политики, BOM/CRLF). Верификация: report-parse.smoke поднабор A1, A13
   (формат) зелёный.
3. **`lib/report-parse.mjs`: ролевые валидаторы** (§3.1–§3.7: rule-5 движок,
   blockers, consistency, not_verified). Верификация: полный A-набор зелёный.
4. **`scripts/dev-loop-op.mjs`: каркас CLI + `report-check`** (COMMANDS/FLAGS,
   ролевая матрица флагов, построение путей §2.2, коды §2.3). Верификация:
   B1, B4, B5, B7 зелёные.
5. **Финальное покрытие**: B2/B3/B6/B8 + §6.3 регресс + полный прогон всех смуков.
6. **Doc-правки §5 тем же коммитом** (после решения ОВ-Г1/Г3/Г4); перекрёстная
   проверка ссылок grep'ом (DoD 7).
7. **Отчёт и передача на приёмку**: фикстуры, решения ОВ-Г, эскиз совместимости с
   этапом 2 (DoD 9), предложение статуса master §5a.

## 10. Финальные решения open-questions 2026-12-11 (приоритет над §0–§9)

Источник: `docs/plans/dev-loop-scripts-open-questions.md`, решения 5, 15, 16, 17,
19, 24 и раздел «Правки, которые эти решения вносят в планы/доки». Где §0–§9
противоречат §10 — действует §10.

### 10.1 `dev-loop-op.mjs` уже существует

- Этап 2 создал `scripts/dev-loop-op.mjs` (transition/dispatch). Этап 4 **расширяет**
  его: `COMMANDS`/`FLAGS` + `report-check`, не пересоздаёт файл.
- `lib/report-parse.mjs` — новый lib; CLI остаётся тонким. Если `dev-loop-op.mjs`
  переходит порог 1000 строк, разрешён additive split в `lib/op-*.mjs` с сохранением
  публичного CLI.

### 10.2 `recovery` в JSON invalid-отчёта

- `report-check` для `valid:false`/`present:false` добавляет объект
  `recovery: { kind: "infra_retry" | "user_action", retries_left?: <n>, runbook?: <text> }`.
- `infra_retry` — cap 2 (default; `report-check` не читает state, поэтому
  `budget.max_infra_retries` учитывает Orchestrator); `user_action` — runbook-строка
  для пользователя.
- `valid:false` — recorded not verified + блокер-маршрут (ОВ-Г1); категория
  блокера — union §10 (см. 10.4), без новой PROCESS-категории.
- `present:false` — тоже `recovery: user_action` (runbook: сначала создать отчёт).

### 10.3 Gate Reviewer §7

- Явные поля: `verdict` (pass|fail) — обязателен; `Checked`, `Remarks` — секции;
  `task`/`attempt` — N/A, опциональны и не валидируются как обязательные.
- `report-check --role gate-reviewer` принимает минимум §7; лишние поля — quirks.

### 10.4 Blocker category union §10

- Валидация `category` — union `IMPLEMENTATION|REVIEW|PLAN|EXTERNAL`.
- Ролевые подмножества шаблонов не сужают валидацию; отсутствие/мусор → missing/invalid.

### 10.5 Reset `Change:`

- Значение валидно, если **начинается** с enum-токена
  `approach|decomposition|executor specialization`; хвост — аннотация,
  не invalid. Exact-match больше не требуется.

### 10.6 Integration и prose items

- `integration.md` — валидировать **все** `## Report` (OВ-Г8 default), каждый
  с `report: <1-based index>`.
- Прозаические label-items (Requirements, Acceptance criteria, Quality и т.п.) —
  advisory `not_verified[]`; hard только поля/секции/rule-5/enum.
- Integration review не проверяется (решение 24; риск зафиксирован).

### 10.7 DoD-добавление

- Smoke: `recovery` для invalid/present:false; gate-reviewer §7; Reset `Change:`
  с аннотацией; union §10; все `## Report` integration; код 4 — резерв.
- `dev-loop-op.smoke` зелёный после расширения; stage 0–3 smoke зелёные.

## 11. Приёмка (2026-12-11)

- Статус: approved. `report-parse` smoke 62/62; `dev-loop-op` 227/227; регресс
  note 133/133, WAL 131/131, state-io 150/150, journal 106/106, fs 68/68,
  watchdog 10/10.
- Независимое ревью: PASS без BLOCKING/MAJOR. Проверены роли §4–§10, rule-5,
  Blocker union, Reset-префикс, gate §7, multi-report integration, `recovery`,
  read-only, коды 0/2/3 (4 — резерв).
- `report-check` расширяет существующий `dev-loop-op.mjs` (903 строки, split не
  нужен); `lib/report-parse.mjs` — чистый парсер.
- Известные MINOR/INFO follow-up: F1 (smoke не перебирает missing/enum для всех
  ролей), F2 (`integration.fields` — массив per-report, absent `{}`), F3
  (`buildEvidence` обрезается на `;`), F4 (markdown bold/backtick `N/A`/`Change`
  дают false invalid), F5 (`buildExitCode` не проверяется как `<int>`), плюс
  INFO по стилю/шапке smoke/пустым Blocker-записям. F2–F5 желательно закрыть до
  обкатки на реальных отчётах; не блокируют этап 5.
