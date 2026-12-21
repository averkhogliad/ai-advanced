# План работы по дистрибуции скиллов agent-role и dev-loop

- Дата: 2026-12-21
- Статус: реализация завершена — этапы 0–3, 4.1, 4.2, 4.3 (проектный скоуп) выполнены с доказательствами; релиз `v0.1.0` опубликован на GitHub; ревью 2026-12-21 — замечания закрыты (README-формулировка матрицы смягчена — вернуть «Tested» после П.4; висячие указатели на удалённый план-док вычищены из шапок семи скриптов; смоук-сьюты зелёные — 3.6); ожидаются проверки владельца — раздел 13
- Основание: финальная рекомендация `docs/reports/summary-and-recommendation.md` (раздел 3, «Итог»)
- Проверка фактов: официальный репозиторий `vercel-labs/skills` — `README.md`, `docs/commands.md`, `docs/agents.md` (сверено 2026-12-21)

## 1. Зафиксированные решения

| # | Решение |
|---|---|
| 1.1 | Архитектура: переносимое ядро (Agent Skills) + `Vercel Skills CLI` из git-репозитория + тонкие harness-заглушки. Собственный установщик и package manager не пишутся |
| 1.2 | Канал: только git (GitHub или другой git-хост). Исключены полностью, не отложены: публикация npm-пакета в реестр, каталог skills.sh, собственный веб-домен `.well-known`. Вариант «npm-из-git» (корневой `package.json` с полем `skills`, реестр не затрагивается) — опционально в будущем. Уточнено владельцем 2026-12-21: единственный хост — GitHub `averkhogliad/ai-advanced` (public); зеркала Sourcecraft/Gitverse отменены (репозиторий не зазеркален) |
| 1.3 | Один репозиторий (текущая раскладка `skills/agent-role/`, `skills/dev-loop/` плюс `rules/`, `docs/`). Разделение не требуется: CLI выбирает скиллы через `--skill`, lock пишет commit и `skillPath` на каждый скилл отдельно. Скиллы связаны методологией (контракты dev-loop ссылаются на session role-routing rule) — один pin commit даёт согласованный срез |
| 1.4 | Скоуп установки — параметр команды (`-g` — глобально, без флага — в проект), выбирает потребитель; CLI не привязывает скоуп к скиллу, скиллы его не навязывают. Оба режима рабочие для обоих скиллов. При любой установке dev-loop в проекте живут только его рабочие артефакты — `.execution/`, `dev-loop/config.yaml`, `dev-loop/backlog.yaml`; портативные инструкции остаются в каталоге скилла («the two do not mix» — `dev-loop/README.md`). Типовые сценарии для доки этапа 3: глобально — личная методология поверх всех проектов (текущий режим владельца: оба скилла стоят глобально); в проект — командная воспроизводимость: `skills-lock.json` коммитится, CI-frozen |
| 1.5 | Имена скиллов не меняются: `agent-role`, `dev-loop`. Переименование `dev-loop` ломающее (пути `dev-loop/config.yaml`, namespace команд `/dev-loop …`, заглушки). Коллизия с чужим скиллом у потребителя решается `--rename` на стороне потребителя (переименовывает установленную копию; lock хранит оригинальный `skillName`) |
| 1.6 | Windows-симлинки вне скопов дистрибуции: локальный прогон — зона владельца. В доках дистрибуции symlink — метод по умолчанию, `--copy` — опция для окружений без симлинков |
| 1.7 | Третий харнесс smoke-матрицы этапа 5 — Codex; решение владельца 2026-12-21. Это параметр внутреннего QA-прогона дистрибуции, не выбор за потребителя: у потребителя CLI сам детектит установленные агенты и предлагает интерактивный выбор целей (`docs/agents.md`), `-a` — только для неинтерактивных/CI-прогонов |
| 1.8 | Версионирование для потребителей — git-теги (подтверждено владельцем 2026-12-21: semver с `v`-префиксом): `add averkhogliad/ai-advanced@<тег>` даёт осмысленную точку, lock пинит commit; main — всегда releasable |
| 1.9 | Слой `rules/` — ручная доставка отдельным слоем (рекомендация исходного отчёта §3.4), в устанавливаемые скиллы не входит: контракты ролей ссылаются на глобальные протоколы (`confirmation.md` и др.); без них скиллы работают, подтверждающая дисциплина — на потребителе; install-доки содержат строку-пререквизит |

### Проверенные факты (закрывают большую часть пункта 4.1 старой редакции)

| Факт | Источник |
|---|---|
| `skills-lock.json` v2, `computedHash`, pin `commit`; `skills install`/`sync` берут commit из lock; `--frozen-lockfile` в CI (`CI`/`GITHUB_ACTIONS`) включён по умолчанию | README, docs/commands.md |
| Источники: `owner/repo`, `owner/repo@тег\|SHA`, полный URL, URL подкаталога скилла, GitLab, Azure Repos, любой git URL (`git@…`, `ssh://…`, `https://git.example.com/…`), локальный путь | docs/commands.md |
| Приватные репозитории: тот же синтаксис; auth — git credentials → `gh repo clone` → SSH; `GITHUB_TOKEN`/`GH_TOKEN` опционально | docs/commands.md |
| `--rename`: меняет папку, ключ lock, `name` в установленной копии; оригинал хранится в lock | docs/commands.md |
| Скоупы: проект `./<agent>/skills/` (для OpenCode/Codex и универсальных — `.agents/skills/`; Claude Code — `.claude/skills/`), глобально `~/<agent>/skills/`; глобальный lock `~/.agents/.skill-lock.json` | docs/commands.md, docs/agents.md |
| `skills check` — read-only, exit 1 при обновлениях/локальных правках — готовый CI-гейт дрейфа | docs/commands.md |
| Аудит: публичные GitHub-скиллы при `update`/`use` проходят пассивный security-аудит skills.sh; отключение `--bypass-audit` (флаг подтверждён) или `DO_NOT_TRACK=1`/`DISABLE_TELEMETRY=1` | docs/commands.md |
| Node >= 22.20 на стороне потребителя | README |
| `context: fork` и hooks — только Claude Code; переносимое ядро на них не завязано | docs/agents.md |
| Харнессы: OpenCode, Claude Code, Codex, Cursor + 74 других (канон — docs/agents.md) | README |
| Детект установленных агентов и интерактивный выбор целей установки; `-a, --agent` — явное таргетирование для CI/неинтерактивных сценариев; «Install to the current project by default; pass `-g` for user-wide» | README, docs/agents.md, docs/commands.md |

Закрыто этапом 2 (2026-12-21): `docs/creating-skills.md` требует `name` (lowercase, дефисы — у обоих скиллов выполнено) и `description` (что делает + когда использовать — выполнено) — по `metadata` документирован только `metadata.internal`. Ключи `license`/`compatibility`/`version`/`status`/`metadata.layer` в доке не упомянуты; живая проверка 4.2 (2026-12-21, `npx -y skills add ./skills`: `--list` и install) показала — CLI принимает недокументированные ключи end-to-end (Found 2 skills, установка, lock v2), fallback удаления ключей не потребовался

## 2. Этап 0 — самописные скрипты дистрибуции (первый пункт работ)

Проверено 2026-12-21: скриптов дистрибуции в скиллах нет. Установочный скрипт удалён до переработки (`skills/dev-loop/harnesses/README.md:29` — «The install script is removed pending rework»). В `skills/dev-loop/scripts/` только процессные утилиты и смоук-тесты; в `agent-role` скриптов нет; вендоринга зависимостей нет (все импорты — node builtins).

Действие: удалять нечего. Остаток — устаревшая формулировка про удалённый скрипт — убирается в этапе 3 при переработке install-документации.

## 3. Этап 1 — устранение коллизий терминов

### 3.1. Итоговая таблица коллизий

| Термин | Смысл в скиллах | Смысл в дистрибуции | Решение |
|---|---|---|---|
| harness | платформа (доминирует: `harness-agnostic`, `harnesses/`, per-harness) и тест-каркас: `scripts/lib/smoke-harness.mjs`, «eval harness» в ai-специализациях | целевая платформа (OpenCode, Claude Code, Codex) | переименовать скилловый тест-смысл (1a, 1b); «harness» = платформа остаётся каноничным |
| adapter | per-harness execution adapter (`agent-contracts.md` §14, planned) и «openspec adapter» — адаптер batch-источника очереди | harness-слой под харнесс | переименовать batch-смысл → «source» (1c); «адаптер» остаётся за execution-адаптерами; слой регистрации в дистрибуционных доках — «регистрационные заглушки» |
| artifact | «planning artifact»/«requirement artifact» (`statement-prep.md`, `feature.md`, `roles/system-analyst.md`; код: `ARTIFACT_ROOTS`, `plan-artifacts-commit`, `artifactBody`, поля стейта) | harness-файлы дистрибуции (команды, rules, agents, hooks, MCP) | без переименования: термин вшит в код и стейт-форматы. Дистрибуционные доки обязаны квалифицировать: «файлы дистрибуции»/«harness-файлы»; голое «артефакты» в дистрибуционном контексте запрещено |
| core | «mandatory core» — обязательный набор для batch-снапшота (`batch-schema.md:156`) | «переносимое ядро» скилла | без переименования: dev-loop всегда «mandatory core», дистрибуция всегда «переносимое ядро» |
| domain | backend/frontend/ai — ядро role-routing | «свой домен `.well-known`» (DNS; исключено решением 1.2) | профилактически: «веб-домен (DNS)» в доках, если упоминание когда-либо понадобится |
| provider | «planning provider» (dev-loop) и «LLM provider» (ai-специализации) | не используется | коллизии нет: обе стороны всегда квалифицированы |
| stub | регистрационная заглушка (`harnesses/`) и тестовая заглушка (qa-специализации) | заглушки регистрации | обе стороны квалифицированы, оставить |
| smoke / eval / sync / registry / consumer | внутренние смоуки, LLM-eval, backlog-синхронизация, внутренние реестры | инсталл-smoke, активационный eval, `skills sync`, npm-каталог, репозиторий-потребитель | термин-оф-искусство, контексты не пересекаются; квалификаторы в дистрибуционных доках |

Принцип: переименовывается скилловая сторона только там, где смысл реально другой и правка дешева; термины, вшитые в код/стейт, не трогаются — однозначность обеспечивают квалификаторы на стороне дистрибуции, чьи документы пишутся с нуля. Потребители переименований — только внутренности скиллов; `rules/` эти термины не использует (проверено поиском), волнового эффекта нет.

### 3.2. Операции 1a — `smoke-harness.mjs` → `smoke-runner.mjs`

- Переименовать `skills/dev-loop/scripts/lib/smoke-harness.mjs` → `smoke-runner.mjs`; шапка-комментарий «shared smoke-test harness» → «shared smoke-test runner».
- Обновить импорты (строки по текущему состоянию, искать по содержимому):
  - `scripts/dev-loop-note.smoke.mjs` (стр. 19)
  - `scripts/dev-loop-report.smoke.mjs` (стр. 19)
  - `scripts/dev-loop-op.smoke.mjs` (стр. 18)
  - `scripts/dev-loop-wal.smoke.mjs` (стр. 18)
  - `scripts/dev-loop-batch.smoke.mjs` (стр. 19)
  - `scripts/lib/report-parse.smoke.mjs` (стр. 11)
  - `scripts/lib/batch-io.smoke.mjs` (стр. 18)
  - `scripts/lib/state-io.smoke.mjs` (стр. 19)
  - `scripts/lib/journal.smoke.mjs` (стр. 26; стр. 331 — переменная `harnessUrl` → `runnerUrl`)
- Внутри `journal.smoke.mjs`: метки проверок `harness: …` (стр. 307–355), префиксы фикстур `dev-loop-harness-`, `dev-loop-harness-cli-` (стр. 310, 320), комментарий секции self-test — заменить на `runner`.

### 3.3. Операции 1b — «eval harness» → «eval runner» (agent-role)

- `skills/agent-role/specializations/developer/ai.md`: стр. 8 («eval-harness wiring») и стр. 33 («via the eval harness») → «eval runner».
- `skills/agent-role/specializations/qa/ai.md`: стр. 8 («eval harness») → «eval runner».
- `skills/agent-role/specializations/consultant/ai.md`: стр. 13 («Harness and eval: …») → «Eval infrastructure: …».

### 3.4. Операции 1c — batch «adapter» → «source» (dev-loop)

- `skills/dev-loop/references/batch-schema.md`: стр. 81 («the selected adapter»), 82 («the openspec adapter»), 83 («The adapter reads»), 173 («(adapter, or a selection file)») → «source» в формулировках; согласуется с существующим флагом `--source openspec` и «queue sources».
- `skills/dev-loop/scripts/lib/batch-io.mjs`: стр. 455 — комментарий про «adapter (`--source openspec`)» переформулировать через «source».
- `skills/dev-loop/scripts/dev-loop-batch.smoke.mjs`: стр. 283, 290, 300 — метки проверок «the adapter …» → «the openspec source …».

### 3.5. Словарь дистрибуционных документов

Применяется во всех текстах, создаваемых в этапах 3–5:

- «регистрационные заглушки» — слой регистрации команд (`harnesses/`); «адаптер» — только execution-адаптеры (planned);
- «файлы дистрибуции»/«harness-файлы» — никогда голое «артефакты»;
- «переносимое ядро» — portable core;
- «активационный eval», «инсталл-smoke» — дистрибуционные значения терминов eval/smoke;
- «репозиторий-потребитель» — consumer repo.

### 3.6. Проверка этапа

Прогон смоук-сьютов скилла после правок 1a/1c (`node` по каждому `*.smoke.mjs` в `scripts/` и `scripts/lib/`). Запуск — отдельное подтверждение по протоколу `confirmation.md`.

Выполнено 2026-12-21 (после завершения, с прогоном на актуальном дереве): 11 сьютов, все exit 0 — dev-loop-op 227 passed / 0 failed, dev-loop-fs 185 / 0, dev-loop-batch 154 / 0, dev-loop-wal 134 / 0, dev-loop-note 133 / 0, dev-loop-report 102 / 0, journal.smoke 107 / 0, state-io.smoke 150 / 0, batch-io 63 / 0, report-parse 62 / 0, watchdog 10 passed / 0 failed. Итог `SUMMARY: 0 failed / 11 total`; метки `runner:` в `journal.smoke.mjs` подтверждены фактическим прогоном.

## 4. Этап 2 — аудит ядер (Agent Skills)

- Сверить frontmatter обоих `SKILL.md` с `docs/creating-skills.md` (ключи `name`, `description`, `license`, `compatibility`, `version`, `status`, `metadata.layer`): допустимость нестандартных ключей, требования спецификации.
- `agent-role/SKILL.md`: `compatibility: opencode` → формулировка под мульти-харнесс доставку (сохранив факт: доставка `role-routing.md` зависит от instructions-механизма харнесса).
- Аудит CLI-контракта скриптов: `--help`, `--json`, коды возврата (отказ 2 / сбой 3 и др.) для `dev-loop-fs.mjs`, `dev-loop-op.mjs`, `dev-loop-wal.mjs`, `dev-loop-batch.mjs`, `dev-loop-report.mjs`, `dev-loop-note.mjs`, `dev-loop-stall.mjs`, `watchdog.mjs`, `utc-now.mjs`; точечные правки при пробелах.
- Вендоринг отсутствует — подтверждено (node builtins); `__pycache__`/`node_modules`/`venv` не появляются (в `.gitignore` при необходимости добавить).

## 5. Этап 3 — install-документация

### 5.1. Канонический поток потребителя (источник текста для доков)

```
# оба скилла, глобально (личная методология поверх всех проектов):
npx skills add averkhogliad/ai-advanced --skill agent-role --skill dev-loop -g -y

# или оба в проект (командная воспроизводимость, lock коммитится):
npx skills add averkhogliad/ai-advanced --skill agent-role --skill dev-loop -a opencode -a claude-code -y

# обновление — всегда явное; скоуп тем же параметром:
npx skills check       # read-only гейт: exit 1 при обновлениях/локальных правках
npx skills update -g   # глобальные
npx skills update -p   # проектные

# свежий клон / CI:
npx skills install     # восстановление из skills-lock.json; в CI (CI/GITHUB_ACTIONS)
                        # --frozen-lockfile включён по умолчанию
```

Точная версия при установке: `add averkhogliad/ai-advanced@<тег|SHA> --skill …`. Требование к потребителю: Node >= 22.20. Скоуп — параметр установки, не свойство скилла (решение 1.4).

Дополнения, идущие в install-доки (этап 3): попробовать до установки — `npx skills use averkhogliad/ai-advanced@dev-loop` (без инсталляции); смешанные репо (свои + установленные скиллы) — `add … --gitignore`; обновление dev-loop — только между циклами, при отсутствии активного цикла: `RUNNING`-стейт и инструкции должны соответствовать одной версии.

### 5.2. Правки файлов

- `skills/dev-loop/harnesses/README.md` — переработать разделы Install/Uninstall: убрать формулировку про удалённый скрипт; описать установку через `npx skills` (поток 5.1) + ручной fallback (копирование заглушки из `opencode/`/`claude/` в реестр команд харнесса с подстановкой `{{SKILL_DIR}}`); применить словарь 3.5; задокументировать `--rename` fallback и телеметрию/аудит (`DO_NOT_TRACK=1`/`DISABLE_TELEMETRY=1`, `--bypass-audit`). Не предписывать потребителю целевые харнессы: CLI детектит установленные агенты и предлагает интерактивный выбор; `-a` — для CI/неинтерактивных прогонов.
- Роутеры-заглушки (`harnesses/opencode/dev-loop.md`, `harnesses/claude/dev-loop.md`) остаются на месте: `npx skills` ставит скиллы (`.agents/skills/` + линки в skill-каталоги агентов), но не создаёт записи в реестрах команд харнессов — это отдельный механизм. Регистрация не precondition (`SKILL.md`, §2.1: bare name каноничен, `/` — украшение); заглушки — convenience для слэш-вызова из composer'а. Мигрировать некуда и незачем. Проверка 2026-12-21: CLI копирует каталог скилла как есть, `{{SKILL_DIR}}` не подставляет — ручной fallback (копирование заглушки + подстановка) остаётся единственным способом регистрации; agent-role в заглушках не нуждается — его `command.md` загружает скилл по имени через skill-механизм, без путей.
- Миграция `harnesses/config.example.yaml` → `references/config.example.yaml`: копируемый шаблон проектного конфига — не harness-артефакт, наследие удалённого установочного скрипта; канонический дом — `references/` рядом с `config.defaults.yaml` (материю конфига `SKILL.md`, §5 относит к `references/`). Обновить указатели: `harnesses/README.md` (раздел Config example), `dev-loop/README.md` (строка `harnesses/` в таблице структуры, строка «copyable example» в разделе Project configuration). При миграции убрать машинный пример `worktrees_root: D:/dev-loop-tools` (заменить универсальным) и переписать комментарии-указатели относительно каталога скилла — в установленной копии путь не `skills/dev-loop/…`, а `.agents/skills/dev-loop/…` (проект) или `~/.agents/skills/dev-loop/…` (глобально).
- `skills/dev-loop/README.md` — раздел «Install commands» привести к новому потоку.
- `skills/agent-role/README.md` — раздел доставки `role-routing.md` по харнессам: opencode (instructions-конфиг → путь установленной копии: `~/.agents/skills/agent-role/role-routing.md` при глобальной установке, путь внутри проекта — при проектной); claude-code (эквивалентный механизм); codex. Оба скоупа — равноправные режимы (решение 1.4).
- Корневой `README.md` репозитория (создать): точка входа дистрибуции — что это, команды установки (поток 5.1, оба скоупа), Node >= 22.20, матрица поддержки (протестировано: opencode, claude-code, codex; ожидаемо: остальные по Agent Skills spec — `docs/agents.md`), строка-пререквизит `rules/` (решение 1.9), правило обновления dev-loop между циклами, `skills use` до установки, `--gitignore` для смешанных репо.

## 6. Этап 4 — дистрибуция через `npx skills` (verify-then-fix)

- 4.1. Гейт перед публикацией: видимость решена владельцем 2026-12-21 — GitHub public; зеркала Sourcecraft/Gitverse отменены владельцем 2026-12-21 (репозиторий не зазеркален); релизный тег `v0.1.0` (решение 1.8); предпубликационная гигиена — секреты/PII, машинные пути, указатели корректны под установленным layout'ом; висячий контрактный указатель `smoke-runner.mjs:4` → `docs/plans/dev-loop-scripts-stage-0.md` (файла нет; закрыто — П.5: шапки и метки переформулированы 2026-12-21); сверка команд потока с актуальной версией CLI; обнаружение нашей раскладки `skills/<name>` (`add averkhogliad/ai-advanced --list`).
- 4.2. Самотест до публикации: `npx skills add ./skills` (локальный путь — поддерживаемый источник) в scratch-проект; кандидат в CI нашего репозитория (этап 5). Выполнено 2026-12-21: `Found 2 skills` (раскладка обнаружена), установить в `C:\Users\avver\AppData\Local\Temp\opencode\skills-add-smoke` — `.agents/skills/{agent-role,dev-loop}` (18/70 файлов, полные копии), `skills-lock.json` v2 c `computedHash` на каждый скилл, метод `copied` на Windows сам выбран CLI, каталог реестров команд не затронут (`.opencode` не создан), `{{SKILL_DIR}}` в заглушках не подставлен (как задокументировано), `references/config.example.yaml` в установленной копии на месте
- 4.3. Тестовые установки из опубликованного репозитория: оба скоупа (глобально — текущий режим владельца; в проект — командный путь с lock); харнессы opencode, claude-code, codex; при приватном репозитории — проверка auth-цепочки (git credentials → `gh` → SSH, `GITHUB_TOKEN`). Выполнено 2026-12-21 (проектный скоуп): `--list` из GitHub — «Repository cloned», Found 2 skills; установка head в scratch — 2 скилла, `skills-lock.json` v2: `sourceType: github`, `commit 4019d39…`, `skillPath` на каждый скилл; установка `@v0.1.0` — в lock записаны `ref: v0.1.0` и `commit 3f4096f…` (релизный коммит); `computedHash` dev-loop (`5f93b27a…`) идентичен между двумя независимыми установками из разных коммитов — детерминизм подтверждён; расхождение hash с ранним локальным снапшотом (fde2575e) объяснено хронологией — локальный снапшот был снят до подстановки owner (правка в `harnesses/README.md`), не дефект. Глобальный скоуп и переезд ручных установок — не выполнены (затрагивает живой `~` владельца — отдельный шаг); пилотный реальный потребитель — не начат.
- 4.4. CI потребителя: `skills-lock.json` коммитится; `npx skills@<version> install` в пайплайне — версия CLI запинена для воспроизводимости (frozen по умолчанию в CI); `npx skills check` как гейт дрейфа (exit 1). Node >= 22.20 в образе.

## 7. Этап 5 — smoke-матрица и активационный eval

- Матрица «скилл активировался × скрипт отработал» по харнессам opencode, claude-code, codex; оба режима установки из 1.4 (глобальный и проектный).
- `agent-role`: активационный eval по `description` (авто-триггер) на каждом харнессе; чек-лист триггерных сценариев.
- `dev-loop`: контракт вызова (bare name каноничен, регистрация не precondition — `SKILL.md` §2.1) + запуск скриптов по документированному контракту без ручной установки зависимостей.
- Codex: проверить наличие нативного механизма регистрации команд; заглушка `harnesses/codex/` — только если он даёт реальную эргономику, иначе bare-name контракт достаточен.
- Самотест из локального пути (4.2) — постоянный шаг CI нашего репозитория, если оправдал себя.

## 8. Этап 6 — вне MVP

- `rulesync`/автоматизация слоя заглушек при 3+ харнессах или нескольких форматах артефактов дистрибуции.
- Опционально: «npm-из-git» (корневой `package.json` с полем `skills`, git-зависимость, `skills sync -y`; реестр не затрагивается) — только при реальной потребности в npm-эргономике.
- Полировка CLI: выделенный флаг `--help`/`-h` у девяти скриптов (сейчас usage печатается на `unknown_command`/missing args и в сообщении отказа; отдельный JSON-флаг не нужен по контракту — вывод структурный по умолчанию).
- Исключено навсегда (решение 1.2): публикация в npm-реестр, каталог skills.sh, собственный веб-домен `.well-known`.

## 9. Критерии приёмки

1. В чистом репозитории-потребителе `npx skills add averkhogliad/ai-advanced` устанавливает `agent-role` и `dev-loop` в выбранный потребителем скоуп (глобально или в проект) и в выбранные харнессы; скиллы активируются.
2. Скрипты скилла запускаются по документированному контракту без ручной установки зависимостей.
3. Обновление по lock-файлу воспроизводимо в CI потребителя; дрейф обнаруживается `npx skills check` (exit 1).
4. Команды `/dev-loop …` работают в поддерживаемых харнессах через тонкие заглушки; семантика остаётся в канонических файлах скилла.
5. Самописных скриптов дистрибуции нет; термины соответствуют таблице 3.1 и словарю 3.5.
6. Корневой README даёт полный quick-start (установка, скоупы, Node >= 22.20, матрица поддержки, пререквизит `rules/`); релизные теги позволяют потребителю запинить осмысленную версию (`add … @<тег>`).

## 10. Риски и ограничения

- Переименования 1a/1c затрагивают код смоуков — митигация: прогон сьютов после правок (отдельное подтверждение).
- Frontmatter может потребовать правок по `docs/creating-skills.md` — этап 2, точечно.
- Активация `agent-role` зависит от доставки `role-routing.md` через instructions-механизм харнесса, не только от факта установки скилла — покрывается этапами 3 и 5.
- Приватные репозитории: auth-цепочка git/gh/SSH — задокументирована, не блокер.
- Пассивный аудит skills.sh публичных GitHub-скиллов при `update`/`use`: потребитель может видеть findings; флаги отключения задокументировать.
- Node >= 22.20 — требование к окружению потребителя.

## 11. Протокол подтверждений

Каждый этап с побочными эффектами — отдельный раунд `rules/confirmation.md`: этап 1 (переименования), запуск смоук-сьютов, этап 2 (правки frontmatter/скриптов), этап 3 (переработка доков), этап 4 (команды установки, CI), этап 5 (прогоны матрицы). Данный документ — план; его сохранение согласовано запросом владельца.

## 12. Открытые параметры

- Решено владельцем 2026-12-21: источник GitHub — `averkhogliad/ai-advanced` (public, remote `origin`, ssh); видимость — public на обоих хостах; схема тегов — `v` + semver, релиз `v0.1.0`.
- Отменено владельцем 2026-12-21: зеркала Sourcecraft/Gitverse — репозиторий не зазеркален; канал — только GitHub (`averkhogliad/ai-advanced`, public).

## 13. Отложенные проверки владельца (единственный остаток работ)

Реализация завершена; ниже — оставшиеся проверки. Каждая запускается по сигналу владельца как отдельный раунд `rules/confirmation.md`.

- **П.1. Глобальный переезд** (остаток 4.3): `npx skills add averkhogliad/ai-advanced --skill agent-role --skill dev-loop -g -y` поверх ручных установок в `~/.agents/skills/` (instructions-конфиг opencode указывает туда же — путь не меняется). Тронут живой `~` владельца — выполняется синхронно, не в фоне. Проверка после: delivery `role-routing.md` жив, lock глобальный (`~/.agents/.skill-lock.json`) управляет обновлениями. Закрывает критерий приёмки 1 в глобальной части.
- **П.2. Пилотный проект-потребитель** (остаток 4.3): реальный проект с `dev-loop/config.yaml` — проектная установка из GitHub, `skills-lock.json` коммитится, `npx skills check` зелёный. Закрывает критерии 1 и 3 на реальном проекте.
- **П.3. CI потребителя** (4.4): в пайплайн проекта-потребителя — `npx skills@<version> install` (frozen по умолчанию в CI) и `npx skills check` как гейт дрейфа (exit 1); Node >= 22.20 в образе. Закрывает критерий 3.
- **П.4. Smoke-матрица и активационный eval** (этап 5): матрица «скилл активировался × скрипт отработал» по opencode, claude-code, codex в обоих скоупах; активационный eval `agent-role` по `description` (чек-лист триггерных сценариев); проверка нативного механизма команд Codex — заглушка `harnesses/codex/` добавляется только при реальной пользе. После прогона вернуть поддерживающую формулировку матрицы поддержки в корневом `README.md` («Tested: …» — смягчена ревью 2026-12-21). Закрывает критерии 1, 2, 4.
- **П.5. Висячий контрактный указатель** (4.1 INFO): ЗАКРЫТО 2026-12-21 — указатели на удалённый `docs/plans/dev-loop-scripts-stage-0.md` вычищены из шапок семи скриптов (`smoke-runner.mjs`, `journal.smoke.mjs`, `state-io.smoke.mjs`, `state-io.mjs`, `journal.mjs`, `errors.mjs`, `yaml-subset.mjs`) и из меток self-test (`journal.smoke.mjs`, `state-io.smoke.mjs`); контрактное содержание удержано инлайн (self-test-указатель в `smoke-runner.mjs`, карта кодов возврата в `errors.mjs`, описание фикстур в `state-io.smoke.mjs`).
- **П.6. Полировка CLI** (этап 6, по желанию): выделенный `--help`/`-h` у девяти скриптов.
- **П.7. Релиз `v0.2.0` после П.1–П.4:** в тег должны войти README-поправки (снятие зеркал — после `v0.1.0`, поддержанная формулировка матрицы поддержки), чистка шапок скриптов (включая факт об импортёрах в шапке `smoke-runner.mjs`) и правки `dev-loop/README.md`; публикованный `v0.1.0` не двигать.
