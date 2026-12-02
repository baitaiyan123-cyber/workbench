from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from agent_workbench.agent.collaboration import (
    AgentReportData,
    DelegationPlan,
    DelegationTaskSpec,
    build_report_digest,
    normalize_report,
)


@dataclass(frozen=True)
class ChildResult:
    task: DelegationTaskSpec
    report: AgentReportData | None
    error: str | None = None


class OrchestrationRunner:
    """Coordinates a bounded, one-level parent/child execution lifecycle."""

    def __init__(
        self,
        *,
        planner: Callable[[], Awaitable[DelegationPlan]],
        child_runner: Callable[[DelegationTaskSpec], Awaitable[Any]],
        parent_runner: Callable[[str], Awaitable[Any]],
        emit: Callable[[str, dict[str, Any]], Awaitable[None]],
        content: str,
        max_concurrency: int = 3,
    ) -> None:
        self.planner = planner
        self.child_runner = child_runner
        self.parent_runner = parent_runner
        self.emit = emit
        self.content = content
        self.max_concurrency = max(1, min(3, max_concurrency))
        self.status = "pending"
        self.plan: DelegationPlan | None = None
        self.reports: list[AgentReportData] = []
        self.failures: dict[str, str] = {}
        self._cancelled = False
        self._active: set[asyncio.Task[ChildResult]] = set()
        self._active_by_task: dict[str, asyncio.Task[ChildResult]] = {}

    async def start(self) -> None:
        self.status = "planning"
        await self.emit("orchestration.started", {"content": self.content})
        try:
            plan = await self.planner()
        except Exception as exc:
            self.status = "running"
            await self.emit("orchestration.plan_invalid", {"error": str(exc)})
            await self.parent_runner("")
            self.status = "succeeded"
            return

        self.plan = plan
        if not plan.split:
            self.status = "running"
            await self.emit("orchestration.plan_skipped", {"reason": plan.reason})
            await self.parent_runner("")
            self.status = "succeeded"
            return

        self.status = "waiting_for_approval"
        await self.emit(
            "orchestration.plan_created",
            {
                "reason": plan.reason,
                "tasks": [
                    {
                        "id": task.id,
                        "title": task.title,
                        "role": task.role,
                        "instruction": task.instruction,
                        "priority": task.priority,
                        "depends_on": list(task.depends_on),
                    }
                    for task in plan.tasks
                ],
            },
        )

    async def confirm(self, accepted: bool) -> None:
        if self.status != "waiting_for_approval" or self.plan is None:
            raise RuntimeError("no pending collaboration plan")
        if not accepted:
            self.status = "running"
            await self.emit("orchestration.plan_rejected", {})
            await self.parent_runner("")
            self.status = "succeeded"
            return

        self.status = "running"
        await self.emit("orchestration.plan_confirmed", {})
        completed: set[str] = set()
        pending = {task.id: task for task in self.plan.tasks}
        while pending and not self._cancelled:
            runnable = [
                task for task in pending.values()
                if set(task.depends_on) <= completed
                and not set(task.depends_on).intersection(self.failures)
            ]
            if not runnable:
                for task in pending.values():
                    self.failures[task.id] = "依赖任务失败或无法调度"
                break
            runnable.sort(key=lambda task: (task.priority, task.id))
            batch = runnable[: self.max_concurrency]
            results = await asyncio.gather(*(self._run_child(task) for task in batch))
            for result in results:
                pending.pop(result.task.id, None)
                if result.error:
                    self.failures[result.task.id] = result.error
                else:
                    completed.add(result.task.id)
                    if result.report is not None:
                        self.reports.append(result.report)

        if self._cancelled:
            self.status = "cancelled"
            await self.emit("orchestration.cancelled", {})
            return

        if self.failures:
            await self.emit("orchestration.partial_failure", {"failures": self.failures})
        await self.emit("orchestration.waiting_for_children", {"count": len(self.reports)})
        await self.parent_runner(build_report_digest(self.reports))
        self.status = "succeeded"
        await self.emit("orchestration.completed", {"report_count": len(self.reports)})

    async def _run_child(self, task: DelegationTaskSpec) -> ChildResult:
        await self.emit(
            "child_run.started",
            {"task_id": task.id, "title": task.title, "role": task.role},
        )
        current = asyncio.current_task()
        if current is not None:
            self._active.add(current)
            self._active_by_task[task.id] = current
        try:
            result = await self.child_runner(task)
            report = result if isinstance(result, AgentReportData) else normalize_report(result)
            child_run_id = result.get("child_run_id") if isinstance(result, dict) else None
            report_payload = {"task_id": task.id, "summary": report.summary, "confidence": report.confidence}
            if isinstance(child_run_id, str):
                report_payload["child_run_id"] = child_run_id
            await self.emit(
                "child_run.report_created",
                report_payload,
            )
            await self.emit("child_run.completed", {"task_id": task.id})
            return ChildResult(task=task, report=report)
        except asyncio.CancelledError:
            await self.emit("child_run.cancelled", {"task_id": task.id})
            return ChildResult(task=task, report=None, error="子任务已取消")
        except Exception as exc:
            error = str(exc)
            await self.emit("child_run.failed", {"task_id": task.id, "error": error})
            return ChildResult(task=task, report=None, error=error)
        finally:
            if current is not None:
                self._active.discard(current)
                self._active_by_task.pop(task.id, None)

    async def cancel(self) -> None:
        self._cancelled = True
        for task in tuple(self._active):
            task.cancel()
        if self.status not in {"succeeded", "failed", "cancelled"}:
            self.status = "cancelled"

    async def retry(self, task_id: str) -> None:
        if self.plan is None:
            raise RuntimeError("没有可重试的协作计划")
        if task_id not in self.failures:
            raise RuntimeError("该子任务当前不可重试")
        task = next((item for item in self.plan.tasks if item.id == task_id), None)
        if task is None:
            raise RuntimeError("该子任务不存在")
        await self.emit("child_run.retrying", {"task_id": task_id})
        result = await self._run_child(task)
        if result.error:
            self.failures[task_id] = result.error
            return
        self.failures.pop(task_id, None)
        if result.report is not None:
            self.reports.append(result.report)

    async def cancel_child(self, task_id: str) -> None:
        task = self._active_by_task.get(task_id)
        if task is None:
            raise RuntimeError("该子任务当前不可取消")
        task.cancel()
