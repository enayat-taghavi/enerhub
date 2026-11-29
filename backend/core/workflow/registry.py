"""
رجیستری گردش‌های کار (ت۱ طرح ۲.۳). هر ماژول گردش‌های خود را با `contribute('workflows', WorkflowSpec(...))`
اعلام می‌کند؛ هسته هیچ نام ماژول، نقش یا مجوزی را نمی‌شناسد و فقط اعلام را می‌سنجد.

اعتبارسنجی تنبل است، چون ready() اپ‌های ماژول پس از اپ‌های هسته اجرا می‌شود: `workflow_specs()` در اولین
فراخوانی می‌سنجد و کش می‌کند؛ بررسی سامانه‌ای workflow.E001 همان سنجش را بی‌کش اجرا می‌کند.
"""
from dataclasses import dataclass, field

from django.core.exceptions import ImproperlyConfigured

# نوع مرحله: «تأیید» با قاعده‌های ت۶ رد می‌شود؛ «بررسی» و «اجرا» همیشه اجباری‌اند
APPROVE = 'approve'
REVIEW = 'review'
EXECUTE = 'execute'
STEP_KINDS = (APPROVE, REVIEW, EXECUTE)

# رفتار مرحلهٔ بی‌دریافت‌کنندهٔ اصلی (طرح نبودن نفر): رد شود یا منتظر بماند
SKIP = 'skip'
WAIT = 'wait'
MISSING_ACTIONS = (SKIP, WAIT)

ACT = 'act'
RETURN = 'return'
REJECT = 'reject'
# طرح عودت و برگشت مبلغ (ر۱): برگشت به مرحلهٔ قبلیِ اعلام‌شده (StepSpec.back_to) بی‌بستن گردش
SEND_BACK = 'send_back'
STEP_ACTIONS = (ACT, RETURN, REJECT, SEND_BACK)
# اقدام‌های پیش‌فرض مرحله؛ send_back فقط با اعلام صریح و back_to
DEFAULT_ACTIONS = (ACT, RETURN, REJECT)

# نوع کار ارجاع (ر۲ طرح ۲.۳-و): «ارجاع» اقدام می‌خواهد، «برای اطلاع» فقط رؤیت؛ هرگز نوع مرحلهٔ اعلام‌شده نیست
REFER = 'refer'
INFORM = 'inform'
REFERRAL_KINDS = (REFER, INFORM)

# وضعیت‌های پایانی که به on_state_change داده می‌شوند (به‌جای کلید مرحله)
COMPLETED = 'completed'
RETURNED = 'returned'
REJECTED = 'rejected'
CANCELLED = 'cancelled'
# طرح نبودن نفر: پایان با رد شدن مرحلهٔ پرداخت (نمونه completed با settled_outside=True). فقط گردشی که مرحلهٔ
# payment دارد این حالت را در on_state_change می‌گیرد، پس ماژولی که payment اعلام نکرده هرگز آن را نمی‌بیند.
SETTLED_OUTSIDE = 'settled_outside'
TERMINAL_STATES = (COMPLETED, RETURNED, REJECTED, CANCELLED, SETTLED_OUTSIDE)


@dataclass(frozen=True)
class StepSpec:
    """یک مرحلهٔ گردش: نقش انتساب دریافت‌کننده و مجوز بخشی لازم برای اقدام (ت۳)."""
    key: str
    title_fa: str
    role: str
    permission: str
    kind: str
    actions: tuple = DEFAULT_ACTIONS
    # ص۸ طرح ۳.۶: قلاب اختیاری required(obj) -> bool برای مرحلهٔ «تأیید»، «اجرا» یا «بررسی» پس از پرداخت؛ False یعنی رد شدن هنگام ارسال
    # (مرحلهٔ پرداختِ ردشده با این قلاب پرداخت بیرون از سامانه نیست؛ گردش بی آن تمام می‌شود)
    required: object = None
    # فقط «بررسی» و «اجرا»: رد شدن هنگام رسیدن وقتی تنها دارندهٔ نقش مرحله ثبت‌کننده است (مثل قاعدهٔ ۳ ت۶؛
    # بی هیچ دارنده‌ای کار همچنان منتظر مدیر کل می‌ماند)
    skip_when_creator_only: bool = False
    # فقط «اجرا»: ثبت‌کننده هم دریافت‌کنندهٔ این مرحله است و روی سند خودش اقدام می‌کند (مرحله‌های پیش تأیید شده‌اند)
    creator_may_act: bool = False
    # طرح نبودن نفر (۱۲ آبان ۱۴۰۵): مرحلهٔ پرداخت؛ فقط «اجرا» و پس از آن فقط مرحله‌های after_payment. رد شدنش =
    # پرداخت بیرون از سامانه
    payment: bool = False
    # None یعنی تنظیم شرکت/گردش؛ 'wait' یا 'skip' گزینهٔ قفل‌شده برای این مرحله (س۱)
    fixed_missing_action: str | None = None
    # ل-۰ (امضاکنندهٔ انتخابی): قلاب اختیاری assignees(obj) -> list[user_id]؛ گیرندهٔ مرحله به‌جای دارندگان نقش
    # همین کاربران انتخاب‌شده روی سند‌اند، یکی‌یکی و به همان ترتیب (هر نفر یک کار با target_user). نقش و مجوز
    # مرحله فقط برای برچسب کار و تنظیم «نبودن نفر» است و برای اقدام سنجیده نمی‌شود. فهرست خالی یعنی رد شدن مرحله.
    assignees: object = None
    # طرح عودت و برگشت مبلغ (ر۱): کلید مرحلهٔ قبلی که «برگشت» (SEND_BACK) به آن می‌رود
    back_to: str | None = None
    # مرحلهٔ پس از مرحلهٔ پرداخت (مثل تأیید نهایی)؛ با «پرداخت بیرون از سامانه» همراه مرحلهٔ پرداخت رد می‌شود
    after_payment: bool = False
    # مرحلهٔ با گیرندهٔ انتخابی می‌تواند مقصد برگشت (send_back) باشد
    back_target_ok: bool = False
    # اقدام این مرحله فقط از صفحهٔ سند انجام می‌شود (داده‌های پرداخت درون‌سندی)
    act_in_document: bool = False
    # مسیر اختصاصی این مرحله در فرانت؛ جایگزین route کلی WorkflowSpec می‌شود
    route: str | None = None
    # فقط «تأیید»: False یعنی سقف مبلغ شرکت/بخش (WorkflowThreshold) برای این مرحله تعریف نمی‌شود و اثری ندارد
    # (ماژول نیاز مرحله را خودش با قلاب required می‌سنجد)
    amount_threshold: bool = True
    # وقتی True است، «عودت» (RETURN) فقط در نبود مقصد «برگشت» داده می‌شود و در غیر این صورت باید از «برگشت» به مرحلهٔ قبل استفاده کرد
    return_only_without_back_target: bool = False

    def skips_without_recipient(self, creator_id, holders) -> bool:
        """مرحلهٔ بی‌دریافت‌کنندهٔ اصلی رد می‌شود؟ «تأیید» همیشه (قاعدهٔ ۳ ت۶)؛ بقیه فقط با skip_when_creator_only."""
        if self.kind == APPROVE:
            return True
        return bool(self.skip_when_creator_only and creator_id and holders == {creator_id})


@dataclass(frozen=True)
class WorkflowSpec:
    """
    اعلام یک گردش.
    - on_state_change(obj, state, instance): state کلید مرحلهٔ تازه یا یکی از TERMINAL_STATES؛ ماژول
      وضعیت سند خودش را به‌روز می‌کند (ت۲).
    - summary(obj) -> dict: دست‌کم 'title'؛ موتور آن را JSON-امن ذخیره می‌کند (Decimal به رشته).
    - route: الگوی مسیر صفحهٔ سند در فرانت با '{id}'.
    - بخش سند از getattr(obj, f'{section_field}_id') و مبلغ (اختیاری) از getattr(obj, amount_field).
    - project_field: سند بی‌بخش ولی دارای پروژه «در سطح پروژه» است؛ دریافت‌کننده انتساب فعال همان پروژه و شرکتش.
    - company_field (ص۷ طرح ۳.۶): سند بی‌بخش و بی‌روژه «در سطح شرکت» است و شرکتش از
      getattr(obj, f'{company_field}_id') می‌آید؛ دریافت‌کننده فقط انتساب فعال سطح همان شرکت.
    - view_permission (اختیاری): مجوز بخشی که دارنده‌اش در بخش سند سابقهٔ گردش آن را هم می‌بیند (API سابقه).
    - referral_only (ر۱۵ طرح ۲.۳-و): سند بی‌مرحله که فقط ارجاع می‌گیرد (steps=())؛ با engine.open_for_referral.
    """
    key: str
    version: int
    entity_kind: str
    title_fa: str
    steps: tuple
    on_state_change: object
    summary: object
    route: str
    section_field: str | None = 'section'
    project_field: str | None = None
    company_field: str | None = None
    amount_field: str | None = None
    view_permission: str | None = None
    referral_only: bool = False
    # گام ط طرح اصلاح رسید: با تنظیم شرکتی creator_may_approve_own، ثبت‌کننده (نه مدیر کل) در همهٔ مرحله‌ها
    # دریافت‌کنندهٔ اصلی می‌ماند و روی سند خودش اقدام می‌کند، مثل creator_may_act؛ خاموش یعنی رفتار پیشین
    company_self_approval: bool = False
    # چ۶ طرح کارهای چت: ارجاع‌دهنده می‌تواند خودش را هم گیرنده کند («کار برای خودم»)؛ خاموش یعنی 400 self_target
    allow_self_target: bool = False
    # دکمهٔ «حذف» کارت «کارهای من» (اختیاری): can_delete_document(user, entity_id) -> bool و
    # delete_document(request, entity_id) که حذف را با قاعده‌های خود ماژول انجام می‌دهد (خطا = پاسخ خطا)
    can_delete_document: object = None
    delete_document: object = None
    _index: dict = field(default=None, init=False, repr=False, compare=False, hash=False)

    def __post_init__(self):
        object.__setattr__(self, 'steps', tuple(self.steps))
        object.__setattr__(self, '_index', {s.key: s for s in self.steps})

    @property
    def step_keys(self) -> list:
        return [s.key for s in self.steps]

    def step(self, key):
        return self._index.get(key)


_CACHE: dict | None = None


def _declared() -> list:
    from platform_core.registry import contributions
    out = []
    for item in contributions('workflows'):
        if isinstance(item, (list, tuple)):
            out.extend(item)
        else:
            out.append(item)
    return out


def _fail(msg):
    raise ImproperlyConfigured(f'گردش کار: {msg}')


def _validate_step(spec, step, ranks, perm_specs):
    from accounts.scoped_permissions import SECTION, permission_scope
    where = f'«{spec.key}» مرحلهٔ «{getattr(step, "key", step)}»'
    if not isinstance(step, StepSpec):
        _fail(f'{where}: مرحله باید StepSpec باشد')
    if not step.key or not isinstance(step.key, str):
        _fail(f'{where}: کلید مرحله خالی است')
    if step.key in TERMINAL_STATES:
        _fail(f'{where}: کلید مرحله نباید یکی از وضعیت‌های پایانی {TERMINAL_STATES} باشد')
    if step.kind not in STEP_KINDS:
        _fail(f'{where}: نوع مرحلهٔ «{step.kind}» نامعتبر است')
    actions = tuple(step.actions)
    if not actions or ACT not in actions or any(a not in STEP_ACTIONS for a in actions):
        _fail(f'{where}: اقدام‌های مجاز باید زیرمجموعهٔ {STEP_ACTIONS} و شامل «act» باشند')
    if ranks.get(step.role) is None:
        _fail(f'{where}: نقش «{step.role}» اعلام نشده یا رتبه ندارد')
    if step.permission not in perm_specs or permission_scope(step.permission) != SECTION:
        _fail(f'{where}: مجوز «{step.permission}» اعلام نشده یا بخشی نیست')
    # «بررسی» پس از پرداخت (after_payment) هم قلاب می‌گیرد: تایید نهایی حسابدار فقط در سند بازگشایی‌شده (۳ آذر ۱۴۰۵)
    if step.required is not None and (
            not (step.kind in (APPROVE, EXECUTE) or (step.kind == REVIEW and step.after_payment))
            or not callable(step.required)):
        _fail(f'{where}: قلاب required فقط برای مرحلهٔ «تأیید»، «اجرا» یا «بررسی» پس از پرداخت و callable مجاز است')
    if step.skip_when_creator_only and step.kind == APPROVE:
        _fail(f'{where}: skip_when_creator_only برای مرحلهٔ «تأیید» لازم نیست (قاعدهٔ ۳ ت۶)')
    if step.creator_may_act and step.kind != EXECUTE:
        _fail(f'{where}: creator_may_act فقط برای مرحلهٔ «اجرا» مجاز است')
    index = spec.steps.index(step)
    earlier = [s.key for s in spec.steps[:index]]
    pay_index = next((i for i, s in enumerate(spec.steps) if getattr(s, 'payment', False)), None)
    if step.payment:
        later = spec.steps[index + 1:]
        if step.kind != EXECUTE or pay_index != index or any(
                not getattr(s, 'after_payment', False) or getattr(s, 'payment', False) for s in later):
            _fail(f'{where}: payment فقط یک بار، از نوع «اجرا» و فقط با مرحله‌های after_payment پس از آن مجاز است')
    if step.after_payment and (pay_index is None or index <= pay_index or step.payment):
        _fail(f'{where}: after_payment فقط برای مرحله‌های پس از مرحلهٔ پرداخت مجاز است')
    if step.act_in_document and not step.payment:
        _fail(f'{where}: act_in_document فقط با payment=True مجاز است')
    if step.route is not None and (not isinstance(step.route, str) or '{id}' not in step.route):
        _fail(f'{where}: مسیر اختصاصی مرحله باید «{{id}}» داشته باشد')
    target_step = spec.step(step.back_to) if step.back_to is not None else None
    if step.back_to is not None and (
            step.back_to not in earlier
            or (target_step is not None and target_step.assignees is not None and not target_step.back_target_ok)):
        _fail(f'{where}: back_to باید کلید مرحله‌ای پیش از همین مرحله باشد')
    if SEND_BACK in actions and step.back_to is None:
        _fail(f'{where}: اقدام send_back فقط با back_to مجاز است')
    if step.fixed_missing_action not in (None,) + MISSING_ACTIONS:
        _fail(f'{where}: fixed_missing_action باید None یا یکی از {MISSING_ACTIONS} باشد')
    if step.assignees is not None:
        if not callable(step.assignees):
            _fail(f'{where}: قلاب assignees باید callable باشد')
        if step.skip_when_creator_only or step.creator_may_act or step.payment:
            _fail(f'{where}: assignees با skip_when_creator_only، creator_may_act و payment جمع نمی‌شود')


def validate_specs(items=None) -> dict:
    """سنجش اعلام‌ها بی‌کش؛ خروجی {key: WorkflowSpec}. خطا: ImproperlyConfigured با نام کلید خطادار."""
    from companies.models import section_role_ranks
    from platform_core.module_catalog import installed_permission_specs
    items = _declared() if items is None else list(items)
    if not items:
        return {}
    ranks = section_role_ranks()
    perm_specs = installed_permission_specs()
    out = {}
    for spec in items:
        if not isinstance(spec, WorkflowSpec):
            _fail(f'اعلام {spec!r} باید WorkflowSpec باشد')
        if not spec.key or not isinstance(spec.key, str):
            _fail(f'کلید گردش خالی است ({spec!r})')
        if spec.key in out:
            _fail(f'کلید «{spec.key}» تکراری اعلام شده است')
        if not isinstance(spec.version, int) or isinstance(spec.version, bool) or spec.version < 1:
            _fail(f'«{spec.key}»: نسخه باید عدد صحیح ۱ یا بیشتر باشد')
        if not spec.entity_kind:
            _fail(f'«{spec.key}»: نوع سند (entity_kind) خالی است')
        for name in ('section_field', 'project_field', 'company_field'):
            value = getattr(spec, name)
            if value is not None and (not isinstance(value, str) or not value):
                _fail(f'«{spec.key}»: {name} باید نام فیلد یا None باشد')
        if spec.section_field is None and spec.project_field is None and spec.company_field is None:
            _fail(f'«{spec.key}»: دست‌کم یکی از section_field، project_field و company_field لازم است')
        if spec.referral_only and spec.steps:
            _fail(f'«{spec.key}»: گردش فقط ارجاع (referral_only) نباید مرحله داشته باشد')
        if not spec.steps and not spec.referral_only:
            _fail(f'«{spec.key}»: دست‌کم یک مرحله لازم است')
        keys = [getattr(s, 'key', None) for s in spec.steps]
        if len(set(keys)) != len(keys):
            _fail(f'«{spec.key}»: کلید مرحله‌ها تکراری است')
        for step in spec.steps:
            _validate_step(spec, step, ranks, perm_specs)
        if spec.view_permission is not None:
            from accounts.scoped_permissions import SECTION, permission_scope
            if spec.view_permission not in perm_specs or permission_scope(spec.view_permission) != SECTION:
                _fail(f'«{spec.key}»: مجوز دیدن سابقه «{spec.view_permission}» اعلام نشده یا بخشی نیست')
        if not isinstance(spec.route, str) or '{id}' not in spec.route:
            _fail(f'«{spec.key}»: مسیر صفحهٔ سند باید «{{id}}» داشته باشد')
        if not callable(spec.on_state_change) or not callable(spec.summary):
            _fail(f'«{spec.key}»: on_state_change و summary باید callable باشند')
        out[spec.key] = spec
    return out


def workflow_specs() -> dict:
    """{key: WorkflowSpec} گردش‌های اعلام‌شده؛ سنجش در اولین فراخوانی و کش."""
    global _CACHE
    if _CACHE is None:
        _CACHE = validate_specs()
    return _CACHE


def reset_workflow_cache() -> None:
    """پاک کردن کش اعلام‌ها (برای تست‌ها)."""
    global _CACHE
    _CACHE = None


def get_spec(key):
    """اعلام گردش با این کلید؛ ناموجود WorkflowError('unknown_workflow') می‌دهد."""
    spec = workflow_specs().get(key)
    if spec is None:
        from .errors import WorkflowError
        raise WorkflowError('unknown_workflow', f'گردش کار «{key}» تعریف نشده است', 400)
    return spec
