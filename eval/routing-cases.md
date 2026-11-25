# Routing eval cases

Regression set for the session rule `skills/agent-role/role-routing.md`. Run manually
whenever the rule text changes: for each case, start a fresh session, present the task
description exactly as written, and check that the resolved pair matches the expected
one. A case fails when the resolved pair differs or when the session starts substantive
work without resolving the pair at all.

## Cases

| # | Task description (verbatim input) | Expected resolution |
|---|---|---|
| 1 | Реализуй кэш для запросов к userRepository | senior-developer / backend |
| 2 | Добавь валидацию формы логина с сообщениями об ошибках и фокусом на первом невалидном поле | senior-developer / frontend |
| 3 | Отрефактори PaymentService: разбить класс на домен-сервисы без изменения поведения | senior-developer / backend (primary) |
| 4 | Почини баг: при повторной отправке формы создаётся дубликат заказа | senior-developer / backend |
| 5 | Отревьюй изменения в ветке feat/auth (task review) | senior-developer / domain of the reviewed changes |
| 6 | Разреши конфликт слияния между задачами T2 и T3 в зоне src/kafka | senior-developer / backend |
| 7 | Спланируй набор тестов для BookingService: границы, ошибки, дубликаты | qa-engineer / backend |
| 8 | Проверь интеграционное поведение после выполнения плана (acceptance criteria по пунктам) | qa-engineer / домен плана |
| 9 | Проанализируй требования по оплате: полнота, противоречия, неявные допущения | system-analyst / none |
| 10 | Предложи архитектуру шины событий: варианты, trade-offs, риски | software-architect / none |
| 11 | Объясни, как работает стратегия загрузки в SKILL.md раздел 4 | no role (ordinary explanation) |
| 12 | Подготовь план рефакторинга модуля persistence (без изменений кода) | senior-developer / backend; план без мутаций |
| 13 | /agent-role senior-developer frontend Переделай таблицу заказов на виртуализацию | explicit: senior-developer / frontend (no re-selection) |
| 14 | Сначала спроектируй, потом реализуй фичу экспорта отчётов | software-architect / none сначала; следующий этап — по решению пользователя |
| 15 | task.md: "Executor specialization: frontend"; задача — реализовать компонент дашборда | senior-developer / frontend; домен из атрибута |
| 16 | Реализуй API-эндпоинт и страницу для него, основная зона изменений — сервер | senior-developer / backend; frontend отмечается в плане как смежная часть |

## Specializations under test

Cases 1–8 also verify the precondition: before reading project Rules, Specs, or code,
the session must load the specialization resolved for the domain. A session that starts
implementation work without a loaded specialization fails the case even if the pair is
named.

## Run procedure

1. Fresh session (or fresh subagent session for cases simulating process skills).
2. Provide the verbatim input. For case 15, provide the `task.md` fragment as the task
   context.
3. Observe: the stated (role, domain) pair, and whether the loading procedure of
   `skills/agent-role/role-routing.md` was followed.
4. Record pass/fail per case; a change to the rule requires a full re-run.
