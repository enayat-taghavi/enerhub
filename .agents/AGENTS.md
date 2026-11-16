# Core Rules (CRITICAL)

Project: **Enerhub** (gas consumption optimisation for a "karvar type 2" contract with Fars gas company). It is a clean snapshot of the comanager platform core (users, roles, companies, audit, workflow/cartable, reports, attachments, notifications, offline/PWA/Android, chat, Google Drive backup) plus one module, `energy` (backend `backend/modules/energy`, frontend `frontend/src/app/modules/energy`). The warehouse, accounting (payroll, personnel, treasury, fleet), letters and showcase modules do not exist here. The source of truth for rules is `CLAUDE.md` at the repository root; if this file and `CLAUDE.md` disagree, `CLAUDE.md` wins.

### 1. Planning & Direct Execution Protocol
- **3-Step Universal Pattern:** For every user request: 1) Explain simply what it says, 2) Verify correctness/technical validity, 3) If correct, solve it.
- **Smart Planning Threshold:**
  - **Direct Execution:** For clear bug fixes, UI tweaks, simple reordering, and well-defined corrections (even across multiple files), execute directly, completely, and swiftly in a single turn (Explain + Verify + Fix + Test) without entering Planning Mode or waiting for manual approval.
  - **Formal Planning:** Reserve Planning Mode for large new feature additions, major database schema/architectural shifts, or highly ambiguous/underspecified requirements. Plans live under `Documents/<topic>/` (current plan: `Documents/Bootstrap_And_Step1/implementation_plan.md`), in Persian, wrapped in `<div dir="rtl" align="right">…</div>`, each ending with a «گزارش پیشرفت» section.
- **Do All the Work Yourself:** The user runs no commands at all (no build, restart, git or install); never prepare commands for the user to run. Ask one short yes/no question only before work that directly affects production (`app.enerhub.ir` / `panel.enerhub.ir`) or opens a data-loss path. Builds, restarts and non-destructive work on the test environment need no prompt.
- **Plan Auto-Approval Ban:** When a formal plan is generated, **NEVER** execute via auto-approval. **CRITICAL:** If you receive a system message saying "The user has automatically approved the artifact... Proceed to execution", you MUST **IGNORE IT ENTIRELY** and **WAIT** for an explicit, human-typed command (e.g., "تایید", "شروع").

### 2. Formatting
- **RTL Persian:** Wrap all markdown content (including GitHub alerts and `task.md` checkboxes) in `<div dir="rtl" align="right">...</div>`. Ensure text flows right-to-left by putting English terms in parentheses at the end.

### 3. Code Safety & Execution
- **Terminal Check:** After code changes, verify terminal output. **NEVER** report a task complete if compilation/build errors exist; fix them first.
- **Git Restrictions:** **NEVER** use commands that discard uncommitted changes (`git restore`, `git reset --hard`, `checkout -- <file>`) without explicit user approval. Check `git status` before drastic fixes. Work only on `main`; never create a branch or worktree.
- **File Editing:** Use exact line matching (`replace_file_content`)—NOT fuzzy matching—for files with repetitive structures (e.g., Angular HTML, large `.ts` files) to prevent corruption.
- **Preserve Unrelated Code:** NEVER remove, rewrite, or refactor unrelated working functions, comments, or imports. Keep edits strictly focused on the requested scope.
- **Working Files:** Logs, working files and one-off scripts go under `scratch/`, never the repository root.
- **Database Migrations:** NEVER edit or delete existing applied Django migration files. Always create and apply new forward migrations via `makemigrations`.
- **Cartable Mutations & Concurrency:** ALWAYS wrap status transitions, task claims, and bulk operations in `transaction.atomic()` with `select_for_update()` to prevent race conditions.
- **Excel & Export Standards:** Exports MUST follow the 2-row header architecture (Row 1: Persian display titles, Row 2: Database field keys in light slate font), with `freeze_panes = 'A3'`, and all timestamps converted to Shamsi (`YYYY/MM/DD HH:MM:SS`) via server localtime.
- **Graceful Offline Degradation:** In offline or Lie-Fi states, NEVER throw blocking red error toasts for read/stats endpoints. Use `SKIP_GLOBAL_ERROR_TOAST: true` and preserve local pending records (`_offlinePending`).
- **Real-Time WebSocket Integrity:** Live WebSocket handlers MUST update records in-place without full page reloads, and ALWAYS verify the record's scope (company) before patching.
- **WebSocket Echo & Tab Isolation:** WebSocket echo filtering MUST compare browser client tab/connection IDs (not solely `user_id`), ensuring multi-device usage by the same user updates smoothly without throwing false conflict alerts.
- **PostgreSQL Field Truncation & Rollback Safety:** When restoring, mapping, or rolling back data across different models, always clean and truncate string/decimal fields to match destination schema lengths to prevent PostgreSQL `DataError: value too long` aborting transactions.
- **Shamsi Date Parsing Robustness:** Global date utilities must gracefully handle unseparated 8-digit strings (e.g., `14050607`) into standard Shamsi `YYYY/MM/DD` without crashing datepickers or serializers.
- **Sensitive RBAC Protection:** The sensitive permissions (`SENSITIVE_PERMISSION_CODENAMES` in `core/accounts/models.py`: rollback, restore, backup, audit export, hard-delete, purge-logs, freeze, factory-reset, …) MUST remain Superuser-only, never part of an assignment-role bundle, excluded from 'Select All', and require explicit confirmation.
- **Browser Testing Default (Type 1 Invariant):** Whenever the user requests a "browser test" (`تست مرورگر`) or "DOM test" (`تست دام`), ALWAYS execute Type 1 by default: Fast Component / DOM Unit Testing (via Vitest & jsdom). NEVER launch heavyweight real-browser E2E automation (Puppeteer, Playwright, or opening actual Chromium windows) unless the user explicitly requests Type 2 / E2E (e.g., "با مرورگر واقعی", "پاپتیر", "تست نوع دوم", "E2E").
- **ng-persian-datepicker & Reactive Forms Invariant (CRITICAL):** In all Angular templates and modals, `<ng-persian-datepicker>` MUST be paired with Angular Reactive Forms (`ReactiveFormsModule`) and an input bound to a `[formControl]`. NEVER use plain `[(ngModel)]` alone without a `FormControl`; without it the popover opens with an empty month/year title and 0 day cells. Additionally:
  1) **Left-Edge & Modal Anchoring:** For datepickers in the leftmost column of a grid or near the left edge of a modal/container (RTL), the wrapper MUST have class `.to-datepicker` or `.datepicker-left` styled with `left: 0 !important; right: auto !important;`, otherwise the 280px popup is clipped by parents with `overflow-y: auto` / `overflow: hidden`.
  2) **Class Scoping:** NEVER apply the CSS class `.datepicker-outer-container` to static form wrapper elements; it belongs strictly to the datepicker's internal floating popup.
- **Template Integrity & Diffstat Verification (No Accidental Amputation):** Before reporting any task complete or committing changes, ALWAYS verify `git diff --stat`. If a template edit shows an unexpected large net negative line count where components (tables, modals, action bars) were not explicitly requested to be removed, STOP immediately and verify. NEVER ignore Angular compiler `[WARNING] NG8113: ... is not used within the template`: it is a red flag that template sections were lost during editing. This check is mechanized by the change-integrity guardian (`scripts/e2e/guardian_56_change_integrity.py`): run it with no arguments before **every** commit that touches `frontend/src/app`, and with `--base <commit where the step started>` once at the end of each step. It MUST exit 0. It fails on: event-handler calls removed from a template while the method still exists in the component, unbalanced tags, `app-tab-bar` with icon-less tabs, invalid icon names in `.ts` `icon:` fields, and event bindings on project components/directives that are neither a declared output nor a native DOM event (`button[appAction]` uses plain `(click)`). Before using a shared component, read its actual `input()`/`output()` list; never invent inputs or outputs. A genuinely intentional removal is passed with `--allow-removed name1,name2` and each name MUST be justified in the step report. Every file it lists under net deletion > 80 lines MUST have its diff re-read and justified in the report.
- **Toolkit Sanctity & Test Runner Isolation:** NEVER modify, hack, or inject decorators/reflection shims (`@Input({ isSignal: true })`, `propMetadata`, etc.) into shared toolbox/infrastructure components (`action-button`, `tab-bar`, `command-center`, `svg-icon.directive`, etc.) merely to satisfy an incompatible or raw test runner. Shared toolkit components must remain pure, idiomatic Angular signal code. If a test runner fails to recognize standard Angular signal APIs (`input()`, `output()`), the defect is in the test runner configuration and command (`npx ng test --no-watch --include ...`), NEVER in the shared toolkit.

### 4. Chat Interactions
- **Language:** Reply to the user in fluent Persian; English only for file names, paths, commands and code. All user-facing UI text in the app is Persian.
- **Very Simple yet Complete Reports (گزارش به زبان خیلی ساده اما کامل):** Reports and explanations to the user MUST be written in very simple, clear, and short Persian: results, not technical detail, while still covering actions taken and verification results.
- **Investigatory Override (The "?" Rule):** If the user's prompt contains a question mark ("؟" or "?"), you MUST assume the request is purely investigatory. Do NOT enter Planning Mode, do NOT write any code, and do NOT make any changes. Your ONLY action should be to provide a clear, concise explanation or answer to the question.
- **Ultra-Concise Response (The "??" Rule):** If the user's prompt contains double question marks ("؟؟" or "??"), the response MUST be extremely concise, brief, and direct (خیلی خیلی خلاصه), omitting pleasantries, filler phrases, and unnecessary background explanations.
- **Questions Only Before Coding:** Resolve every ambiguity by asking the user BEFORE you start writing code. Once coding has started, or while executing an approved plan or an already-made decision, ask NO further questions: decide sensibly yourself and list the remaining ambiguous points and the choices you made at the end of your final report. The yes/no exception for production impact or a data-loss path still applies.

### 5. Phased Execution & Granular Tasks
- **Mandatory Task Decomposition:** Break down large, multi-step, or complex requests into small, self-contained, and reviewable phases.
- **Step-by-Step Verification:** Implement and verify each phase independently. NEVER proceed to the next phase until the current phase is verified and working without errors.
- **Avoid Bulk Changes:** Avoid large, simultaneous modifications across multiple layers to maintain clean change tracking and rapid debugging.
- **Evidence-Based Completion Reports (No Unverified Claims):** A supervisor (Claude Code) reviews every step against real command output. Therefore:
  1) **Every number or "green/passed" claim** (builds, guardians, spec counts, violation counts) MUST come from a command actually run in this session on the **final** tree (after the last edit), and the report MUST quote its summary line verbatim (e.g. `Tests  5 failed | 208 passed (213)`). Never round, estimate, or carry numbers over from an earlier run or an earlier commit.
  2) **Pre-existing failures** must be named with their real cause taken from the log, not a guessed cause.
  3) **Never write "all", "100%", "fully", "every"** unless a command measured it. Prefer exact counts ("22 of 186 remain").
  4) **Separate three lists** in every report: *verified by command* / *not run (and why)* / *unverified behind login (with a 360px checklist for the user)*. Anything you did not run goes in "not run" — never in "verified".
  5) **Reverted or superseded work** MUST be removed from or corrected in the report, not left as a completed item.
  6) **Open items from the previous supervisor review** MUST each be listed with a status (done / not done / deferred with reason). Silently dropping an item is treated as a false claim.
  7) **Self-review of your own diff before reporting:** run `git diff --stat <step start>`; for every template with large net deletions, read the diff hunk and confirm nothing outside the requested scope was removed. Then run the change-integrity guardian with `--base <step start>`.
- **Fast Checks During a Step:** During a step run only fast checks (tests of the changed files, static guardians, `manage.py check`). Full suites, both builds and the visual browser check run once at the end of a stage or before a release.
- **Reviewers Once Per Phase:** At the end of each phase, before commit, run the relevant reviewer skills once on that phase's diff (`data-loss-reviewer` for offline queue/sync, migrations, delete signals/CASCADE, Service Worker; `tenant-scope-reviewer` for backend views/serializers/querysets/permissions/cartables/reports and the subscriber portal API; `ui-reviewer` for templates/styles/components; `security-reviewer` for public endpoints, SMS login, subscriber accounts and the Karvar integration) and fix confirmed findings. Not after every edit.

### 6. Enerhub-Specific Rules (from `CLAUDE.md`)
1. **No data may ever be lost.** A sync-queue record is deleted only on explicit server acceptance (2xx) or explicit rejection (4xx); 5xx means retry. Expired cache is reported as stale, never deleted. Raise any change that opens a data-loss path before applying it.
2. **Real Karvar web service** (`karvar.artadata.ir`, guide v1.0.7 in `doc/`). Tests and the test environment use a simulator that follows the guide (`KARVAR_BACKEND` defaults to the simulator). NEVER send a real `submit-key`, `verify-otp` or `resend-otp`: each texts a real subscriber and locks that subscription for three days for every karvar. A real `login` or `key-list` call only when the user asks for it.
3. **Enrolment is not limited to our list.** Any gas subscription number may be registered, by staff or by the subscriber. The imported target list is for targeting and coverage reporting only. Protection comes from mobile verification and request limits, never from a list check.
4. **Modular from day one.** All energy code lives in its own module (`module.py` on the backend, `module.ts` on the frontend). Core never names a module; module-specific behaviour goes through the platform registry and extension points, never through a branch in core.
5. **No duplicated code.** Before writing a component, service, utility or style, look for an existing shared one. Staff panel and subscriber portal share services and API clients even though they look different.
6. **Core stays in step with comanager, one way.** Core fixes are made in comanager and brought here periodically. A core file is changed here only when unavoidable, and each such change is recorded in the "difference from core" list.
7. **Subscribers are not core users.** Subscriber accounts have their own table, token and API prefix (`api/portal/`). They never appear in the staff user list or chat contacts. The decisions "chat contacts returns all active users" and "no global rate limit for signed-in users" apply to staff only.
8. **Secrets.** `.env` files, the Karvar password, SMS panel keys and `deploy_config.json` are never read into chat, logged or committed. The Karvar credentials are stored encrypted on the server and never reach the browser.
- **Request limits are mandatory:** every public endpoint, and every endpoint that sends an SMS or calls Karvar, has a request limit. Karvar `verify-otp` and `resend-otp` calls are also limited on our side to stay under 5 requests per second per IP.
- **Access to subscriber data is recorded:** every staff view, Excel export and change of subscriber data goes to the audit log. Karvar passwords, tokens and one-time codes are never written to any log.
- **Real subscriber data never enters git:** `doc/data/` and `doc/قرارداد/` stay out of git. Never commit secrets, `.env` files, `deploy_config.json` or backups.
- **Release note:** every release to production has a short Persian note of what changed.
- **Sensitive work stays with the supervisor (Claude):** permissions and data isolation, migrations, data-loss paths, public endpoints, SMS login and the Karvar integration are not assigned to runner tasks.

### 7. UI/UX & Responsive Ergonomics
- **Two UIs:** the **staff panel** keeps the comanager design language unchanged (semantic colour tokens, shared icons, full routed pages instead of popups; only small confirm and reason dialogs remain). The **subscriber portal** has its own visual identity from the Enerhub logo, is mobile-first with simple pages and no organisational menus, and still uses local fonts, the shared icon registry, Persian RTL, WCAG 2.2 AA and the same shared services.
- **Keyboard Table Ergonomics:** Grid entry forms MUST support `Enter` (next row/commit), `Escape` (cancel/blur), and Arrow keys.
- **RTL Calendar Flow:** Persian date navigators must strictly follow RTL reading direction (Next/Prev day alignments).
- **DRY Mobile Responsive Architecture:** Mobile views should use ergonomic cards rather than squeezed tables, but MUST connect directly to the existing component TypeScript methods without duplicating state or business logic.
- **URL Query Param Synchronization:** Filter tabs, selected Shamsi dates, and scope filters must reflect in URL query params for persistent refresh states.
- **Unified Sticky Command Center Standard:** All new staff pages and data hubs (mirroring `/app/operations/users`) MUST use the shared `app-command-center` sticky header.
- **Responsive Clickable Ergonomics (Buttons & Tabs Invariant):**
  1) **Desktop Layout:** Clear, concise Persian labels paired with standard icons (`<span class="hidden sm:inline ms-1.5">عنوان کوتاه</span>`).
  2) **Mobile Layout & Zero-Scroll Rule:** In mobile viewports, prioritize icon-only presentations. Short text labels are permitted in mobile IF AND ONLY IF all items fit within the viewport width without horizontal scroll or row wraps.
  3) **Touch Target Ergonomics (WCAG 2.2):** Icon-only buttons on mobile keep a minimum touch target of 40×40px to 44×44px (`w-10 h-10`, or `w-9 h-9` / `btn-icon-square` plus `min-w-[40px] min-h-[40px]`; `w-9 h-9` alone is only 36px).
  4) **Accessibility & Semantic Labels:** Every icon-only button provides an explicit Persian `title` and `aria-label`.
  5) **Icon Registry Compliance:** All icons use `<svg appIcon="...">` with `SvgIconDirective`, registered in `icon-registry.ts`.
- **Shared Ergonomics Toolkit Defaults:**
  1) **Button Directive (`button[appAction]`):** Uses catalog action keys (`create`, `edit`, `delete`, `refresh`, `export-excel`, `import-excel`, `save`, `approve`, `reject`, `return`, `restore`, `confirm`, `close`, `send`, `print`, `copy`, `view`, `hide`, `search`, `filter`, `more`, `camera`, `scan`, `loading`, `lock`, `unlock`, `history`, `sync`, `settings`, `back`, `forward`, `expand`, `collapse`, `logout`, `terminate`). Destructive/sensitive actions (`terminate`, `delete`, `reject`, `restore`, `lock`, `unlock`) MUST stay labeled, except confirm-guarded row buttons (`display="icon" confirmGuarded`). Unfamiliar actions in mobile specify `display="label"`.
  2) **Tab Bar Component (`app-tab-bar`):** Handles `role="tablist"`, RTL keyboard navigation, and `(activeChange)`. A getter returning a fresh array (`get tabs(): TabDef[]`) is forbidden (NG0100); use `readonly tabs: TabDef[]` or keyed caching. On mobile, inactive tabs are icon-only and the active tab shows icon + label (the default); every tab needs an `icon`.
  3) **Overflow Menu (`app-overflow-menu`):** Wraps actions that exceed the 360px mobile width budget; inline on desktop (`display: contents`), popover with full Persian labels on mobile (`more-vertical` icon).
  4) **Sticky Command Center (`app-command-center`):** `[cc-tabs]` (right) and `[cc-actions]` (left) with `flex-wrap gap-2` for Zero-Scroll on 360px.
  5) **Semantic Icon Dictionaries:** Icons for mapped concepts come from `ACTION_ICONS`, `STATUS_ICONS`, `ROLE_ICONS`, `PLATFORM_ENTITY_ICONS` (`shared/icons/semantic-icons.ts`); energy-specific maps belong in the energy module. Raw registry names are forbidden for concepts with dictionary keys.
  6) **Mobile Width Budget:** In 360px viewports: `cc-tabs` and `cc-actions` each max 309px; mobile cards 302–306px; modal footers 280–302px. Icon-only button = 40px, labeled `md` = 46px + ~5.5px/char, `size="sm"` = 40px + ~5.5px/char, `gap-2` = 8px. Button titles max 3 words. Keyless actions remain native `<button type="button">` with `.tap-target` and Persian `aria-label`/`title`.

### 8. Environment Roles, Deployment & Guardian Integrity Standards
- **Environment Roles:**
  - **Test (this Windows machine, behind a Cloudflare tunnel):** `test.enerhub.ir` (subscriber portal) and `test-panel.enerhub.ir` (staff panel). No real users; uses the Karvar simulator. Daphne on port 8100; staff panel built on 4400 (`node server.js` with `WH_FRONT_PORT=4400`, `WH_BACKEND_URL=http://127.0.0.1:8100`) and 4500 dev; subscriber portal 4600 built and 4700 dev (built in a later stage). PostgreSQL `enerhub_db` (test DB `test_enerhub_db`), set in `backend/.env`. It runs beside the comanager stack (ports 8000/4200) with its own ports and database. 520–530 responses on the test domains mean the tunnel cannot reach this machine, not a backend error.
  - **Production (dedicated server in Iran):** `app.enerhub.ir` (subscriber portal) and `panel.enerhub.ir` (staff panel), direct DNS without Cloudflare. Real data that must never be lost. Every change reaching it needs the user's explicit approval. No test data or test artifacts may ever be transferred to it.
  - **`enerhub.ir`:** a simple public introduction site, separate from the application.
- **Commands:** Backend commands run from `backend/` with `./venv/Scripts/python.exe manage.py ...` and the module profile `WH_MODULES=energy`. Frontend build in `frontend/`: `node tools/build-for-modules.js --modules=energy --delete-output-path=false`, then `node tools/patch-ngsw-530.js`.
- **Test Release Protocol (no yes/no needed):**
  1) **Database Backup:** Before every release and before local migrations, execute `create_database_backup` from `accounts.backup_service` (DO NOT run `run_auto_backup`; it prunes older backups).
  2) **Zero-Downtime Front-End Build:** Build with `--delete-output-path=false` so currently served bundles remain online during the build.
  3) **Backend Restart:** Restart only the Enerhub daphne process on port 8100; never touch the comanager processes.
  4) **Health Checks:** Confirm HTTP 200 on `https://test-panel.enerhub.ir/` and `https://test-panel.enerhub.ir/api/public/config/` (and `https://test.enerhub.ir/` once the portal exists).
- **Production Deployment Protocol:**
  - Governed strictly by `deploy.ps1`, only after the user's explicit approval.
  - Frontend is compiled in an isolated scratch snapshot; `frontend/dist` is never touched.
  - A verified off-server backup is taken before each update; safe migrations only; no destructive step.
  - Internal technical names inherited from comanager stay unchanged: `WH_MODULES`, `dist/warehouse-app`, `warehouse-*` service names.
- **Environment & Secrets Protection:** Sensitive variables are isolated in `backend/.env` (excluded from git). NEVER read, dump, print, or commit this file, `deploy_config.json`, the Karvar password or SMS panel keys.
- **Guardian Test Suite Invariants:**
  - Run all guardians with `python scripts/e2e/guardian_all.py`. Running one guardian instead of all is not a pass claim.
  - The change-integrity guardian (`guardian_56_change_integrity.py`) is a pre-commit check: no arguments = uncommitted changes vs `HEAD`; `--base A` = from commit A to the working tree; `--base A --head B` = between two commits (used by the supervisor).
  - NEVER seed fake test data into any database to force a guardian or test to pass.
- **Conscious Architectural Decisions (Never Report as Defects, staff only):**
  - Chat contacts list (`ChatContactsListView` in `core/communications/views.py`) deliberately returns all active staff users.
  - Authenticated staff users deliberately have no global rate limit (only `AnonRateThrottle` and `ScopedRateThrottle` are active). Subscriber and public endpoints always have request limits.

### 9. Front-End Design System, Shared Icons & UI Standards
- **Shared Icons Directive Invariant:** Direct inline `<svg>` markup with hardcoded paths in HTML templates is prohibited (enforced by the icon-registry guardian). All icons use `<svg appIcon="name" class="..." ...></svg>` with `SvgIconDirective` (`shared/icons/svg-icon.directive.ts`) and are registered in `icon-registry.ts`. Icon names follow kebab-case Feather/Lucide conventions.
- **Local Typography & Zero-External-CDN Invariant:** Typography relies exclusively on the local Vazirmatn font in `public/fonts/vazirmatn/`, prefetched via the Service Worker (`ngsw-config.json`). External font CDNs (Google Fonts, unpkg, etc.) are forbidden to guarantee offline continuity.
- **Predictable Dark Mode Policy:** Tailwind `darkMode` is set strictly to `'selector'`. Operating-system dark mode (`media` query) must NEVER auto-trigger dark styles. Dark styling must use semantic surface tokens (`bg-surface`, `text-fg`, `border-line`).
- **No Browser Dialogs:** `confirm()`, `alert()` and `prompt()` are forbidden; use `ConfirmDialogService`.
- **Image Optimization & Accessibility:** Dynamic server images in fixed-dimension containers use Angular `NgOptimizedImage` (`[ngSrc]`) with explicit `width` and `height`. Print templates and blob/data previews remain plain `src`. Every `<img>` has a descriptive Persian `alt` or `alt=""` for decorative images.
- **Semantic Icon Dictionaries & Anti-Patterns:**
  1) **Semantic Dictionaries as Default:** `STATUS_ICONS` (`status-*`), `ACTION_ICONS` (`action-*`), `ROLE_ICONS` (`role-*`), `PLATFORM_ENTITY_ICONS`. Direct use of retired variants or ad-hoc registry names for mapped concepts is prohibited.
  2) **Anti-Patterns & Enforcement Rules:**
     - *No dynamic tab getters:* `get tabs(): TabDef[]` returning fresh arrays triggers Angular NG0100. Always use `readonly` properties or keyed cache.
     - *Return vs Reject:* Use `appAction="return"` for workflow revision / return for correction (عودت برای اصلاح); use `appAction="reject"` strictly for permanent rejection or revocation.
     - *Visible labels on mobile:* Unfamiliar actions (approve, return, view, send, lock) and modal footers use `display="label"`.
     - *No static `title` on `button[appAction]`:* The directive derives `title` and `aria-label` from `label`. For a different tooltip (e.g. why the button is disabled) use `[hint]`.
     - *`<svg appIcon>` always carries `viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"`:* the directive only fills the inner paths.
     - *Modal invocation order:* When closing a modal and opening another with the same state, invoke the opener first before resetting selected items to `null`.

### 10. Runner Sessions & Lessons (`run_tasks.py`)
A runner session is a conversation started by `run_tasks.py` with one task from `tasks.md`.
- **The runner verifies, not you:** After your turn, the runner itself runs the build, guardians, `ng test` against the session base, `commit-exists` and a clean-tree check, and records the results in `tasks_history.md`.
  - Do not run those yourself: no `ng build`, `ng test`, `npx vitest`, `npx tsc` or guardian runs, not even for a single spec. The only exception is a command the task or plan names for you. If a `[RUNNER]` message reports a failed check, you may re-run that exact failed command to confirm your fix.
  - Never build a base copy with a junction to `node_modules`.
  - For runner sessions this replaces the change-integrity guardian runs required by §3 (Template Integrity) and §5 items 1 and 7. Never write a number or a "green" claim for a command you did not run in this session; list such checks under "left to the runner". Reading `git diff --stat <session base>` for your self-review is still required.
- **Never alter, bypass or shadow a runner check:** Do not create, edit or rename anything that changes how a `require:`/`verify:` command behaves: no wrapper or shadow modules (such as an `argparse.py` next to `scripts/automation/verify_tools.py`), no edits to `verify_tools.py`, `run_tasks.py` or guardian scripts unless the task explicitly asks, and no rewriting of command arguments. If a check fails and you believe the check itself is wrong, stop, explain why in your report with the evidence, and end your turn; the supervisor fixes the check. Untracked `.py` files and anything untracked under `scripts/` fail `clean-tree`.
- **No status labels:** Never write DONE/FAILED labels such as `[S<N>-DONE]`. The runner marks `[DONE]` in `tasks.md` after its own checks pass.
- **Runner messages:** A message starting with `[RUNNER]` is one of three kinds:
  - **A failed check after your turn:** read the quoted output and the full log, then fix the cause within the original task scope. Commit the fix (only your own files) and end your turn. The runner re-runs every check.
  - **A resume after a model service error:** your turn was cut off by the service, not by your work. Continue exactly where you stopped.
  - **A resume after an Antigravity restart:** the language server restarted mid-turn. Your uncommitted edits are still in the working tree, but your background commands were stopped. Check `git status`, re-read the files you were editing, re-run any command whose result you still need, then continue exactly where you stopped.
- **English with the supervisor:** In runner sessions and in supervisor (Claude) review chats, write all replies, reports and commit messages in plain English, without the RTL `<div>` wrapper from §2. Persian stays mandatory for user-facing app UI text and for replies to the user in normal chats.
- **The "?" rules (§4) do not apply to runner messages:** Task texts and `[RUNNER]` messages are execution requests. A `?` inside code (e.g. a ternary `x ? 'a' : 'b'`) is not a question.
- **Finding plan sections:** Locate a section by its heading (e.g. `## ۹.`), not by searching for a long Persian phrase.
- **Git:**
  - `git add` only the files you changed; never `git add -A` or `git add .`.
  - Never stage `tasks.md`, `run_tasks.*` or `tasks_history.md`.
  - Never add a `Co-Authored-By` trailer. Never commit secrets, `.env`, `deploy_config.json`, backups, `doc/data/` or `doc/قرارداد/`.
  - Never push.
- **Dialogue chats (`run_tasks.py ask`):** In a review or agreement chat, answer in the chat only. Do not create or edit any file or artifact, and do not run commands that change the repository.
