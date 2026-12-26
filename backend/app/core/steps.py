"""Step recording protocol and no-op implementation used by pipeline stages."""
from typing import Any, Protocol

STEP_STATUSES = frozenset({
    "running",
    "done",
    "failed",
    "retried",
    "cached",
    "skipped",
    "cancelled",
    "interrupted",
})


class StepHandle(Protocol):
    def activity(self, name: str) -> None: ...
    def update(self, **detail: Any) -> None: ...
    def tokens(self, count: int) -> None: ...
    def end(self, status: str = "done", **detail: Any) -> None: ...


class StepRecorder(Protocol):
    def begin(
        self,
        key: str,
        label: str,
        *,
        part: int | None = None,
        total_parts: int | None = None,
    ) -> StepHandle: ...


class _NullStepHandle:
    def activity(self, name: str) -> None:
        # Intentional no-op for NULL_STEPS.
        return

    def update(self, **detail: Any) -> None:
        # Intentional no-op for NULL_STEPS.
        return

    def tokens(self, count: int) -> None:
        # Intentional no-op for NULL_STEPS.
        return

    def end(self, status: str = "done", **detail: Any) -> None:
        # Intentional no-op for NULL_STEPS.
        return


class _NullStepRecorder:
    def begin(
        self,
        key: str,
        label: str,
        *,
        part: int | None = None,
        total_parts: int | None = None,
    ) -> StepHandle:
        # Signature matches StepRecorder protocol; NULL_STEPS discards all arguments.
        del key, label, part, total_parts
        return _NULL_HANDLE


_NULL_HANDLE = _NullStepHandle()
NULL_STEPS: StepRecorder = _NullStepRecorder()
