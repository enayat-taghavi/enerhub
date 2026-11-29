class TaskError(Exception):
    """خطای قابل نمایش به کاربر؛ status کد HTTP و code کد خطای موتور یا این ماژول است."""

    def __init__(self, message, status=400, code='invalid'):
        super().__init__(message)
        self.status = status
        self.code = code


# نام پیشین برای سازگاری موقت با کدهایی که از communications می‌آمدند
ChatTaskError = TaskError
