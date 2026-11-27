# План: watchdog-тикер для dev-loop (вариант A)

## 1. Контекст и проблема

Оркестратор dev-loop (SKILL.md v5) будится только событиями завершения дочерних
сессий. Тихая смерть ребёнка (прерванный стрим провайдера) оставляет цикл ждать
до вмешательства пользователя. В прогонe commersant 2026-11-26 три ребёнка
умерли: обнаружение заняло 23–31 мин и запускалось вопросами пользователя
(«статус?», «перезапускай») — детект реактивен (P1), «мёртвый до первичного
heartbeat» ребёнок не различается отдельно (P2).

## 2. Решение (выбор пользователя)

Вариант **A** — фоновый node-процесс-тикер, пробуждение родителя только по
аномалии. Сабаагент-тикер отвергнут (model-turn на каждый тик,
джиттер, замусоривание сессий). opencode-automation (вариант C) отвергнут —
привязка к вендору.

**Spike подтверждён** (2026-11-27): фоновый `node -e "setTimeout(..., 45000)"`
завершён через 45005 ms, harness доставил пробуждение с stdout.

## 3. Goals / Non-Goals

**Goals**
- Реакция на смерть ребёнка ≤ `first_heartbeat_sec` (120 с) без участия пользователя.
- Ноль model-turn в здоровом состоянии.
- Самогашение watchdog: план завершён / pause / cancel / max-lifetime.
- Degrade: недоступность watchdog не должна останавливать цикл.

**Non-Goals (нынешняя итерация)**
- Автоматизация/переносимость для других агентских систем и харнесов —
  отдельная будущая работа (запомнено пользователем, приоритет — после
  обкатки текущего решения).
- P6 (slim-профиль для cleanup-циклов) — отдельное дизайн-решение.

## 4. Файлы

| # | Файл | Тип | Содержание |
|---|---|---|---|
| 1 | `skills/dev-loop/scripts/watchdog.mjs` | новый | тикер, node stdlib only |
| 2 | `skills/dev-loop/references/state-schema.md` | правка | блок `watchdog:` в state плана |
| 3 | `skills/dev-loop/roles/orchestrator.md` | правка | старт watchdog на RUNNING; обработка exit-кодов |
| 4 | `skills/dev-loop/commands/pause.md` | правка | создание stop-файла |
| 5 | `skills/dev-loop/commands/cancel.md` | правка | создание stop-файла |
| 6 | `skills/dev-loop/commands/resume.md` | правка | снятие stop-файла, перезапуск |
| 7 | `skills/dev-loop/references/agent-contracts.md` | правка | формат watchdog-сообщения и обработка; **P3: UTC-протокол heartbeat** |
| 8 | `skills/dev-loop/README.md` | правка | упоминание watchdog (кратко) |

## 5. Спецификация `scripts/watchdog.mjs`

- Только node stdlib (fs, path, timers). Запуск: `node watchdog.mjs --dir <execution_dir> [флаги]`.
- Флаги (defaults в скобках): `--first-sec (120)`, `--timeout-min (7)`,
  `--poll-sec (15)`, `--max-lifetime-sec (21600)`, `--stop-file (<dir>/watchdog.stop)`.
- Цикл опроса (каждые `poll_sec`, без model):
  1. Прочитать `state.yaml` плана (регэксп-парсер, без yaml-зависимости).
     Статус `COMPLETED|PAUSED|CANCELLED` → exit 0 (`reason: plan_finished|plan_paused|plan_cancelled`).
  2. Stop-файл существует → удалить, exit 0 (`reason: stopped`).
  3. Задачи со статусом RUNNING: найти их state-файлы
     (`tasks/<id>/*-s*.state.yaml` / `*-s*.progress.md`).
     - Проверка 1 (first-beat, P2): у задачи есть факт старта сессии
       (dispatch-запись: последняя запись `TASK_STARTED` в log.md или
       dispatch-файл), старт старше `first-sec`, а никакого state-файла не
       появилось → аномалия `first_heartbeat_missing`.
     - Проверка 2 (progress, P1): mtime state/progress-файла свежее-бегущего
       ребёнка старше `timeout-min` → аномалия `heartbeat_stale`. Основной
       сигнал — mtime файла (`fs.stat`), строка `last_heartbeat` — справочное
       поле в выводе (устойчиво к P3-ошибкам формата).
  4.Lifetime: время от старта больше `max-lifetime-sec` → exit 0 (`reason: max_lifetime`).
- Аномалия → одна JSON-строка в stdout:
  `{"reason":"heartbeat_stale"|"first_heartbeat_missing","child":"T7-integration-s1","detail":"mtime 14:53:37Z, now 14:15:xx?","elapsed_ms":...}`
  → exit 2. Ошибки чтения/парсинга → JSON `{reason:"watchdog_error",detail}` → exit 3.
- Parent liveness: не полагаться на ppid (ненадёжен на Windows); сиротство
  покрывается `max-lifetime-sec`.

## 6. Контрактные правки

- `roles/orchestrator.md`: вход цикла в RUNNING → старт watchdog
  (one background process, `background: true`, best-effort: недоступен node —
  продолжать по старому реактивному протоколу, зафиксировать в log.md, не fail);
  на любом пробуждении — audit heartbeats всех бегущих детей; при exit 2 —
  протокол SESSION_INTERRUPTED/INFRA_RETRY (лимит 2/попытку сохраняется);
  при exit 0 — гашение зафиксировать GIT_OP-событием; при повторном старте
  задач после гашения — перезапустить watchdog. Watchdog не считается задачей
  цикла: в state.yaml и статусе не отражается, отражается только GIT_OP-событием.
- `commands/pause.md` / `cancel.md`: перед/после смены статуса — создать stop-файл.
- `commands/resume.md`: снять stop-файл (если есть), после PLANNED→RUNNING — перезапуск watchdog.
- `references/state-schema.md`: секция «watchdog» — параметры процесса не
  хранятся в state.yaml (передаются флагами), фиксируются формат stdout,
  stop-файл, правило деградации. Требование к последующим версиям: держать
  дефолты согласоваными с `budget.heartbeat_timeout_min` (7) — watchdog-флаг
  `--timeout-min` по умолчанию читается из state.yaml, если флаг не задан.
- `references/agent-contracts.md`: формат JSON-сообщения watchdog и
  таблица «exit-код → действие оркестратора».

## 7. Тестирование

- Smoke-фixture: синтетическое дерево `.execution/<fixture>` с state.yaml
  (RUNNING task + свежие/протухшие state-файлы, отсутствующий first-beat,
  stop-файл, COMPLETED) — прогон скрипта напрямую node, проверка exit-кодов и JSON.
- E2E: следующий реальный прогон dev-loop — watchdog в RUNNING, наблюдение за
  пробуждением (согласуется с пользователем, не блокирует слияния).

## 8. Acceptance criteria

1. Прогон node smoke-fixture даёт: healthy → скрипт живёт и молчит (тест 30 с),
   stale/missing → exit 2 с корректным JSON, stop-файл / PAUSED / COMPLETED / max-lifetime → exit 0.
2. Скилл-контракты согласованы: ни один док не ссылается на несуществующий
   скрипт; degrade-путь описан в orchestrator.md.
3. Тикер не создаёт model-turn в здоровом состоянии (по конструкции).
4. Реакция на аномалию ≤ 2 мин + poll-сек (замер на fixture).

## 9. Риски

- Ложные срабатывания → лишние SESSION_INTERRUPTED-события: first-beat-порог
  120 с + бюджет infra-retries 2 (итерация не тратится) смягчает.
- Сиротский процесс при смерти сессии: max-lifetime 6 ч.
- Node в системе отсутствует: degrade-путь, цикл продолжается.

## Revision 1

2026-11-27 — первичный план, вариант A утверждён по итогам spike 45005 ms.

## Revision 2

2026-11-27 — P3 включён в объём изменения (решение пользователя, дизайн
закреплён): timestamp детей — жёстко UTC-строка с суффиксом `Z`
(`YYYY-MM-DDTHH:mm:ssZ`), без настройки таймзоны и без offset-формат
в контракте. Предписанные рецепты генерации, один на рантайм (другие запрещены):
- node: `new Date().toISOString()`
- PowerShell 5.1/7+: `[DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')`
  (флаг `-AsUtc` запрещён — PS 7+ only, дета­ль падения в прогоне 26.11)
- POSIX: `date -u +%Y-%m-%dT%H:%M:%SZ`

Невалидный штамп (не `Z`) = нарушение контракта ребёнком: фиксация дефекта в
отчёт/замечания, не молча перерисовывать. Отправку по offset и tz-конфиг —
отвергнуть: смешение форматов ломает лексические сравнения evidence и
расширяет площадь ошибок у читателей; watchdog от формата строки не зависит
(сигнал mtime), строка `last_heartbeat` — справочная.

## Revision 3

2026-11-27 — реализация выполнена и проверена.

- `skills/dev-loop/scripts/watchdog.mjs` — создан (node stdlib); сигнатура и
  exit-коды по разделам 5 плана; дополнено: watch применяется только к
  dispatched-группам (dir + `dispatch[-role].json`), активная сессия
  выбирается по `session` (seq) из dispatch — файлы ранее прерванных сессий
  того же stem не дают ложных флагов.
- `skills/dev-loop/scripts/watchdog.smoke.mjs` — добавлен как поставляемый
  smoke-тест (9 сценариев; результат: 9 passed / 0 failed). В плана из файла 8
  не значился — добавлен сознательно как регрессионный тест скрипта.
- Контрактные правки: `agent-contracts.md` v6 (§11 правило 6 — UTC-протокол;
  §12 — формат отчёта watchdog + dispatch-records), `state-schema.md` v5
  (layout: `dispatch.json`, `dispatch-*.json`, `watchdog.stop`; §4 — Timestamp
  protocol + опциональное событие `WATCHDOG_STOPPED`; §4a — Watchdog protocol;
  §7 — ownership), `roles/orchestrator.md` v6 (resp. 5: dispatch record в
  шаге запуска; 5a: lifecycle watchdog + межпробужденческий аудит),
  `commands/pause.md` / `cancel.md` / `resume.md` v2 (stop-файл; удаление
  stale stop-файла и перезапуск на resume), `workflows/dev-loop.md`
  (STEP_01.4 — dispatch record + старт watchdog; STEP_02.4 — маршрутизация
  exit-2), `README.md` (строка `scripts/`).
- Форма dispatch-контракта принята: `{ at, stem, session }`; гейт-раунд —
  два файла `gate/dispatch-qa.json` и `gate/dispatch-reviewer.json`;
  Planner — `dispatch.json` в корне плана (stem `planner`).
- Проверки: smoke 9/9; `node --check` — ok. E2E-обкатка — следующий реальный
  прогон `/dev-loop exec` (согласуется с пользователем).

