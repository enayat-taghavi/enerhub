# Project rules — Enerhub (gas consumption optimization)

Rules agreed with the user on 16 Nov 2026, after reviewing the rules of the previous project (`E:\comanager`). Exact paths, ports and commands are in "Repository facts" below.

**Language:** always reply to the user in fluent Persian; English only for file names, paths, commands and code. Reports are in very simple language and short: results, not technical detail. All user-facing UI text in the app is Persian.

## What this project is

- Software for a "karvar type 2" contract between Fars gas company and the karvar company (contracts in `doc/قرارداد`): enrol gas subscribers, monitor consumption against the baseline, report savings.
- Built as an independent repository from the comanager platform core (users, roles, companies, audit, workflow/cartable, reports, attachments, notifications, offline/PWA/Android, chat, Google Drive backup) plus an energy module. The warehouse, accounting and letters modules are not part of this repository.
- Two kinds of people use it:
  - **Staff** of the karvar company: the comanager staff panel, username and password.
  - **Subscribers** (the public): their own portal, login with mobile number and our own SMS one-time code.
- Step 1: enrolment through the Karvar web service (`karvar.artadata.ir`, guide v1.0.7 in `doc/`), for staff and for subscribers, plus importing the gas company's target-subscriber list.
- Domains: `enerhub.ir` public site; `app.enerhub.ir` subscriber portal and `panel.enerhub.ir` staff panel; `test.enerhub.ir` and `test-panel.enerhub.ir` for test.

## Rules

- Do what has been asked; nothing more, nothing less.
- Prefer editing existing files; create a file only when needed. No documentation files unless the user asks.
- Working files, logs and one-off scripts go under `scratch/`, never the repository root.
- Read a file before editing it. Keep edits inside the requested scope; never remove or rewrite unrelated working code.
- Validate input at system boundaries.
- Never discard uncommitted changes (`git restore`, `git reset --hard`, `git checkout -- <file>`) without the user's explicit approval; check `git status` first.
- Never edit or delete an applied migration; always add a new forward migration.
- **"?" rule:** a prompt containing "?" or "؟" is investigatory: only explain or answer; change nothing, write no code, no plan. "??" or "؟؟" means an ultra-short, direct answer.
- **Questions only before coding:** resolve every ambiguity by asking the user before writing code. Once coding has started or a plan is approved, ask nothing more: decide sensibly and list the choices made at the end of the report. Exception: the yes/no question below.
- **Direct vs. planned work:** clear fixes and well-defined changes (even multi-file) are done directly and completely in one turn. Large features, schema or architecture changes and ambiguous requests get a written plan first, executed only after the user types an explicit approval («تایید»، «شروع»). An automatic approval message is not an approval.
- **Evidence-based reports:** every number or "passed" claim comes from a command run in this session on the final tree. Report three lists: verified by command / not run (and why) / unverified behind login (with what the user should check).

## Working mode

- **The user runs nothing:** no build, restart, git or install. Never prepare commands for the user to run.
- Permissions are bypass; do not ask for extra approval for commands or edits. Ask one short yes/no question only before work that directly affects production (`app.enerhub.ir`) or opens a data-loss path.
- Work only on `main` in the main checkout. Never create a branch or worktree without the user's permission.
- **Claude is the manager:** for each task Claude picks the executor: itself (small work, or work that needs the context it holds), an executor subagent (never commits), or Antigravity (`tasks.md` plus the command-line runner) for a self-contained, low-risk chunk of about 30+ calls and for releases on the test environment. Sensitive work stays with Claude: permissions and data isolation, migrations, data-loss paths, public endpoints, SMS login and the Karvar integration. Claude reads every executor's actual diff, fixes small findings, commits and reports.
- Never poll with `sleep`; end the turn and let the notification wake the session.

## Environments

The names differ from comanager, where `app` was the test environment. Here:

- Staff and subscribers use separate addresses, so the public portal and the staff panel are separate origins in the browser. The subscriber portal is its own small Angular application in the same repository; the staff panel is the comanager shell.
- **Test.** This Windows machine behind a Cloudflare tunnel: `test.enerhub.ir` (subscriber portal) and `test-panel.enerhub.ir` (staff panel). `enerhub.ir` is already added to Cloudflare. No real users. Builds and restarts need no approval. Uses the Karvar simulator. Runs on its own ports and database beside the comanager stack.
- **Production.** A dedicated server inside Iran, deployed with `deploy.ps1`, direct DNS without Cloudflare: `app.enerhub.ir` (subscriber portal) and `panel.enerhub.ir` (staff panel). Its data is real and must never be lost: safe migrations, a verified off-server backup before each update, no destructive step. Every change reaching it needs the user's explicit approval. No test data is ever moved to it.
- **`enerhub.ir` — public site.** A simple introduction site, separate from the application.
- 520–530 responses on the test domain mean the tunnel cannot reach this machine, not a backend error.

## Hard rules

1. **No data may ever be lost.** A sync-queue record is deleted only on explicit server acceptance (2xx) or explicit rejection (4xx); 5xx means retry. Expired cache is reported as stale, never deleted. Raise any change that opens a data-loss path before applying it.
2. **Real Karvar web service.** Tests and the test environment use a simulator that follows guide v1.0.7. Claude never sends a real `submit-key`, `verify-otp` or `resend-otp` on its own: each one texts a real subscriber and locks that subscription for three days for every karvar. A real `login` or `key-list` call is allowed only when the user asks for it.
3. **Enrolment is not limited to our list.** Any gas subscription number may be registered, by staff or by the subscriber. The imported target list is for targeting and coverage reporting only. Protection against abuse comes from mobile verification and request limits, never from a list check.
4. **Modular from day one.** All energy code lives in its own module (`module.py` on the backend, `module.ts` on the frontend). Core never names a module; module-specific behaviour goes through the platform registry and extension points, never through a branch in core.
5. **No duplicated code.** Before writing a component, service, utility or style, look for an existing shared one and use it. Logic needed in two places is written once in a shared place. Staff panel and subscriber portal share services and API clients even though they look different.
6. **Core stays in step with comanager, one way.** Core fixes are made in comanager and brought here periodically. A core file is changed here only when unavoidable, and each such change is recorded in the "difference from core" list (`differences` in `config/core-sync.json`) so the next update does not lose it. Updates come only through `python scripts/core_sync/core_sync.py status|apply`, which stops on any conflict with that list.
7. **Subscribers are not core users.** Subscriber accounts have their own table, token and API prefix. They never appear in the staff user list or chat contacts. The comanager decisions "chat contacts returns all active users" and "no global rate limit for signed-in users" apply to staff only.
8. **Secrets.** `.env` files, the Karvar password, SMS panel keys and `deploy_config.json` are never read into chat, logged or committed. The Karvar credentials are stored encrypted on the server and never reach the browser.

## Subscriber data

User decision (16 Nov 2026): the only restriction is that real subscriber data never enters git. Claude may open real data files when the work needs it, and the real list may be loaded on the test environment. `doc/data/` and `doc/قرارداد/` stay out of git.

## Security rules

- **Request limits are mandatory.** Every public endpoint, and every endpoint that sends an SMS or calls the Karvar service, has a request limit. A step is not closed without it. Calls to Karvar `verify-otp` and `resend-otp` are also limited on our side to stay under its 5 requests per second per IP, since all our users share one server address.
- **Access to subscriber data is recorded.** Every view, Excel export and change of subscriber data by staff goes to the audit log. Karvar passwords, tokens and one-time codes are never written to any log.
- **Security reviewer.** A `security-reviewer` runs once per step on the step's diff when it touches public endpoints, SMS login, subscriber accounts or the Karvar integration.
- **Release note.** Every release to production has a short Persian note of what changed, kept for the supervisor's notice and for updating the escrowed source code (contract article 13).

## Quality tools (brought from comanager)

- **Guardians:** `python scripts/e2e/guardian_all.py` runs all of them: 29 (`guardian_modularization.py`, import contracts in `.importlinter`) and every `guardian_NN_*.py` (module independence from core, front module fence, shared icon registry, template change integrity, scoped permissions, no browser dialogs, deploy safety, superuser write fence, users page, offline and bundle isolation). Warehouse- and accounting-specific guardians were dropped. Guardians 55 and 59 fail on a core finding that also fails in comanager; the fix is made there and arrives with a core sync.
- **Reviewers,** each once per step on that step's diff, before commit: `data-loss-reviewer` (offline queue, migrations, deletes, service worker), `tenant-scope-reviewer` (views, serializers, querysets, permissions, reports), `ui-reviewer` (templates, styles, components), and the new `security-reviewer`.
- **Skills:** `design-system`, `safe-migration`, `systematic-debugging`, `verification-before-completion`; each invoked at most once per session.
- **Hook guard:** blocks Persian text search in Bash (use the Grep tool), `sleep` longer than 15 seconds and unchecked `migrate`; warns when the conversation grows large.
- **Tests:** during a step only fast checks (tests of the changed files, static guardians, `manage.py check`). Full suites, both builds and the visual browser check run once at the end of a stage or before a release. "Browser test" / «تست مرورگر» means fast component tests; real-browser E2E only when explicitly asked.

## UI rules

- **Staff panel:** the comanager design language unchanged: semantic colour tokens, shared icons (`<svg appIcon>`, no inline svg), local Vazirmatn font with no external CDN, dark mode by selector only, full routed pages instead of popups (only small confirm and reason dialogs remain), icon-only buttons on mobile with touch targets of at least 40×40px and Persian `title` and `aria-label`.
- **Subscriber portal:** its own visual identity taken from the Enerhub logo, mobile-first, simple pages, no organisational menus. It still uses local fonts, the shared icon registry, Persian and right-to-left, WCAG 2.2 AA, and the same shared services (hard rule 5).

## Git

- Private GitHub repository named `enerhub`; work on `main`.
- Never add a `Co-Authored-By` trailer to commits.
- Never commit secrets, `.env` files, `deploy_config.json`, backups, `doc/data/` or `doc/قرارداد/`.
- Claude commits its own work at the end of each step; an executor subagent never commits.

## Token economy (never at the expense of quality)

Cost = context size × number of calls.

- Grep first, then read only the needed range. Do not re-read unchanged files. Use CodeGraph when the repository is indexed.
- Broad searches go to one `Explore` subagent; a known file or symbol is read directly. Never edit from a summary; read the target lines first.
- Send test and build output to `scratch/logs/<name>.log`; bring only the summary and the failure headers into context.
- One chat continues through consecutive steps until its context is large; then commit, write the progress note and hand over with a short continuation message.

## Plans

Plans live under `Documents/<topic>/`, in Persian, wrapped in `<div dir="rtl" align="right">…</div>`, each ending with a «گزارش پیشرفت» section. Current plan: `Documents/Bootstrap_And_Step1/implementation_plan.md` (repository build and step 1).

Internal technical names inherited from comanager (`WH_MODULES`, `dist/warehouse-app`, `warehouse-*` service names) stay unchanged to keep core updates cheap. The repository starts from a clean snapshot of the comanager core without its git history; core changes are made in comanager first.

## Open items

- Which SMS panel provider, and its account: at stage ه Claude compares the options and guides the user to a choice.
- The Iran server details (stage ز) and the user's own subscription number for the real Karvar test (stages ج and ه): ask the user when each is needed, not before.
- The test release steps (tunnel, both test addresses): set at stage و.

## Repository facts

- **Source of the core:** `E:\comanager`; the last synced commit is `source_commit` in `config/core-sync.json`, which also lists the core paths, the paths removed here on purpose and the differences from core.
- **Module:** code `energy`, title «بهینه‌سازی مصرف گاز». Backend `backend/modules/energy` (app `energy`, API `api/energy/`; app `energy_portal`, API `api/portal/`, comes at stage ه). Frontend `frontend/src/app/modules/energy`. Installed profile: `WH_MODULES=energy`.
- **Ports on this machine:** backend 8100; staff panel 4400 (built, `node server.js` with `WH_FRONT_PORT=4400` and `WH_BACKEND_URL=http://127.0.0.1:8100`) and 4500 (dev); subscriber portal 4600 (built) and 4700 (dev). comanager keeps 8000, 4200 and 4300.
- **Database:** PostgreSQL `enerhub_db`, test database `test_enerhub_db`, set in `backend/.env` (template: `backend/env.example`).
- **Backend commands** (in `backend/`): `./venv/Scripts/python.exe manage.py check`; tests by app label, `./venv/Scripts/python.exe manage.py test <app> ...` (a bare `manage.py test` only finds `config` and `integration_tests`). On Windows the venv is installed from `requirements.txt`; `requirements.lock` is for the Linux server.
- **Frontend build** (in `frontend/`): `node tools/build-for-modules.js --modules=energy --delete-output-path=false`. Install with `PUPPETEER_SKIP_DOWNLOAD=1 npm ci`.
- **Test tunnel:** named Cloudflare tunnel `enerhub` (id `eecb83d3-…`), config `%USERPROFILE%\.cloudflared\enerhub.yml` outside git: `test-panel.enerhub.ir` → 4400, `test.enerhub.ir` → 4600. comanager's `cert.pem` was kept as `cert.pem.comanager` beside it (copy in `scratch/cloudflared_backup/`).
- **Running:** `scripts/dev/dev-manager.bat` for people (copy of comanager's `dev-manager-modular.bat` for the energy profile; `[K]` stops only Enerhub); `.claude/launch.json` (`backend-daphne-8100`, `panel-built-4400`, `panel-dev-4500`) for Claude's preview.
- **Local dev admin:** user `admin`; its generated password is in `scratch/dev_admin.txt` (outside git).
