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
        pass

    def update(self, **detail: Any) -> None:
        pass

    def tokens(self, count: int) -> None:
        pass

    def end(self, status: str = "done", **detail: Any) -> None:
        pass


class _NullStepRecorder:
    def begin(
        self,
        key: str,
        label: str,
        *,
        part: int | None = None,
        total_parts: int | None = None,
    ) -> StepHandle:
        return _NULL_HANDLE


_NULL_HANDLE = _NullStepHandle()
NULL_STEPS: StepRecorder = _NullStepRecorder()
