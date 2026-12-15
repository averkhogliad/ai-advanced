# Dev Loop scripting — приёмка инициативы

- date: 2026-12-11
- status: complete; все 8 этапов приняты и интегрированы в `main`
- source plan: `docs/plans/dev-loop-scripts-plan.md`
- scope: `skills/dev-loop` (канонический источник); деплой-копия `.agents` — вне скоупа
- статус на 2026-12-15: код всех 8 этапов в `main`, smoke-наборы зелёные; follow-up из раздела «Известные follow-up» не закрыты (например, F6: `batch-io.mjs` 1402 строки, `state-io.mjs` 1022 строки)

## Этапы

| Этап | Интеграция в main | Реализационные коммиты |
|---|---|---|
| 0 Foundation | `97bdf11` | `dd460cd`, `fd0a662`, `8f51bf0` |
| 1 WAL core | `eae6a31` | `f2221fa`, `65dde34`, `f7f62f1` |
| 2 Guards + dispatch | `679f16d` | `cae940e`, `cd0b2f6` |
| 3 Session-note | `3ded30e` | `979a84d` |
| 4 Report validation | `6c8f009` | `93485ec` |
| 5 Status/notifications | `37cdb39` | `5216f8c`, `2fc9927` |
| 6 Git sequences | `0761744` | `a84aede`, `f79cc81`, `35d0817` |
| 7 Batch ledger | этот коммит | `494227f`, `180e8f9` |

## Итоговые smoke-наборы

| Suite | Checks |
|---|---:|
| `dev-loop-batch.smoke.mjs` | 138 / 0 |
| `lib/batch-io.smoke.mjs` | 63 / 0 |
| `dev-loop-fs.smoke.mjs` | 185 / 0 |
| `dev-loop-wal.smoke.mjs` | 131 / 0 |
| `lib/journal.smoke.mjs` | 106 / 0 |
| `lib/state-io.smoke.mjs` | 150 / 0 |
| `dev-loop-op.smoke.mjs` | 227 / 0 |
| `dev-loop-note.smoke.mjs` | 133 / 0 |
| `dev-loop-report.smoke.mjs` | 102 / 0 |
| `lib/report-parse.smoke.mjs` | 62 / 0 |
| `watchdog.smoke.mjs` | 10 / 0 |
| **Итого** | **1307 / 0** |

## Что закрыто

- WAL: `dev-loop-wal.mjs` — append/apply-state/state-write/check/recover/marker/index;
  append-only, event_id, `ops=`, recovery, marker, index, `RECOVERY_FAILED`.
- Guards/dispatch: `dev-loop-op.mjs`, `lib/transitions.mjs`, `lib/guards.mjs`;
  таблицы переходов, evidence, `blocked_from`, `max_infra_retries`, слоты/areas.
- Session-note: `dev-loop-note.mjs`; progress/micro-state, `stopped`, `session_closed`,
  future-stamp, dispatch-кросс-чек, stop-file, watchdog-argv; стем `integration`.
- Report validation: `lib/report-parse.mjs` + `report-check`; роли §4–§10,
  rule-5, Blocker union, Reset-префикс, multi-report integration, `recovery`.
- Status/notifications: `dev-loop-report.mjs`; `status`, `notify` (23 события),
  progress-table, exec-rejected, ETA из config.
- Git: 8 команд `dev-loop-fs.mjs` + `cycle-remove --allow-empty`; staging ownership
  через merge-base, `GIT_OP`, finalize-фазы, meta-константы, `CYCLE_REMOVED_EMPTY`.
- Batch: `dev-loop-batch.mjs` (7 команд + `continue-check` + `refreeze-tools`),
  `lib/batch-io.mjs`, `dev-loop-stall.mjs`; адаптеры источников, replay/sync,
  tooling freeze/preflight, `BATCH_REFROZEN`.

## Известные follow-up (не блокируют приёмку)

- Stage 0: N1 `normalizeReason` U+2028/U+2029, N2 тесты, F10 календарная дата,
  F11 mixed-EOL fixture.
- Stage 1: N9–N17 (list-set комментарии, relative paths, диагностика check/recover,
  type-проверки, стиль ссылок).
- Stage 2: `dispatch-apply` сниппеты, `blocked_from_unresolved` docs, invalid-enum
  smoke, `minEvidence` уникальность, reason `resumed` при cancel.
- Stage 3: F1 prototype-имена arg-surface, F2 нестроковый heartbeat, F3 cancel.md,
  F4 dispatch stem integration, F5 H4-флаги в §11.
- Stage 4: F1 матрица smoke, F2 `integration.fields`, F3 `buildEvidence` на `;`,
  F4 markdown-обёртки, F5 `buildExitCode` int.
- Stage 5: N1 undecidable BLOCKED в status, N2 newline state.status, N3 localized
  git stderr, N4 тестовые матрицы.
- Stage 6: `isExecutionPath` case на Windows, отдельные failure-smoke, reset
  дублирует `cmdResetStaged`.
- Stage 7: F6 split `batch-io` (~1402) и `state-io` (~1022), F7 test gaps,
  N2 `BATCH_REFROZEN` вне notification map, N3 stale `stall.stop`.

## Ограничения

- Push не выполнялся.
- `.agents` sync — вне скоупа; пользователь переключает деплой-копию на junction
  самостоятельно.
- Синтетические фикстуры по схемам; обкатка на реальных `.execution` — следующий шаг.
