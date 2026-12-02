from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, Literal


READ_ONLY_ROLES = {"explorer", "reviewer", "researcher"}
ALL_ROLES = READ_ONLY_ROLES | {"implementer"}
ROLE_PERMISSION = {
    "explorer": "default",
    "reviewer": "default",
    "researcher": "default",
    "implementer": "full",
}


@dataclass(frozen=True)
class DelegationTaskSpec:
    id: str
    title: str
    role: Literal["explorer", "reviewer", "researcher", "implementer"]
    instruction: str
    priority: int = 0
    depends_on: tuple[str, ...] = ()


@dataclass(frozen=True)
class DelegationPlan:
    split: bool
    reason: str = ""
    tasks: tuple[DelegationTaskSpec, ...] = ()

    def runnable_tasks(self, completed: set[str] | None = None) -> tuple[DelegationTaskSpec, ...]:
        completed_ids = completed or set()
        return tuple(task for task in self.tasks if set(task.depends_on) <= completed_ids)


@dataclass(frozen=True)
class AgentReportData:
    summary: str
    findings: list[dict[str, Any]] = field(default_factory=list)
    recommendations: list[str] = field(default_factory=list)
    artifacts: list[dict[str, Any]] = field(default_factory=list)
    confidence: float = 0.0
    needs_follow_up: bool = False


_TOOL_PROTOCOL_MARKERS = ("<tool_call>", "</tool_call>", "<function=", "</function>")


def _safe_report_summary(value: Any) -> str:
    summary = str(value or "").strip()
    if any(marker in summary for marker in _TOOL_PROTOCOL_MARKERS):
        return "子 Agent 未返回结构化报告，已完成本轮检索尝试。"
    return summary[:4_000]


def _as_mapping(value: Any, label: str) -> dict[str, Any]:
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except json.JSONDecodeError as exc:
            raise ValueError(f"{label} must be valid JSON") from exc
    if not isinstance(value, dict):
        raise ValueError(f"{label} must be an object")
    return value


def parse_delegation_plan(value: Any) -> DelegationPlan:
    payload = _as_mapping(value, "plan")
    split = bool(payload.get("split", False))
    reason = str(payload.get("reason") or "").strip()
    raw_tasks = payload.get("tasks", [])
    if not isinstance(raw_tasks, list):
        raise ValueError("tasks must be a list")
    if len(raw_tasks) > 6:
        raise ValueError("plan cannot contain more than six tasks")

    tasks: list[DelegationTaskSpec] = []
    seen: set[str] = set()
    for index, raw_task in enumerate(raw_tasks, start=1):
        item = _as_mapping(raw_task, f"task {index}")
        task_id = str(item.get("id") or f"task-{index}").strip()
        title = str(item.get("title") or "").strip()
        role = str(item.get("role") or "").strip().lower()
        instruction = str(item.get("instruction") or "").strip()
        if not task_id:
            raise ValueError("task id cannot be empty")
        if task_id in seen:
            raise ValueError(f"duplicate task id: {task_id}")
        if not title:
            raise ValueError("task title cannot be empty")
        if role not in ALL_ROLES:
            raise ValueError(f"unknown role: {role}")
        if not instruction:
            raise ValueError("task instruction cannot be empty")
        raw_dependencies = item.get("depends_on", [])
        if not isinstance(raw_dependencies, list) or not all(isinstance(dep, str) for dep in raw_dependencies):
            raise ValueError(f"task {task_id} depends_on must be a list of IDs")
        tasks.append(
            DelegationTaskSpec(
                id=task_id,
                title=title,
                role=role,  # type: ignore[arg-type]
                instruction=instruction,
                priority=int(item.get("priority", 0) or 0),
                depends_on=tuple(raw_dependencies),
            )
        )
        seen.add(task_id)

    if not split:
        return DelegationPlan(split=False, reason=reason)
    if len(tasks) < 2:
        raise ValueError("split plan must contain at least two tasks")
    task_ids = {task.id for task in tasks}
    for task in tasks:
        missing = set(task.depends_on) - task_ids
        if missing:
            raise ValueError(f"task {task.id} depends on unknown task: {sorted(missing)[0]}")
    _ensure_acyclic(tasks)
    return DelegationPlan(split=True, reason=reason, tasks=tuple(tasks))


def _ensure_acyclic(tasks: list[DelegationTaskSpec]) -> None:
    dependencies = {task.id: set(task.depends_on) for task in tasks}
    visiting: set[str] = set()
    visited: set[str] = set()

    def visit(task_id: str) -> None:
        if task_id in visiting:
            raise ValueError("plan contains a dependency cycle")
        if task_id in visited:
            return
        visiting.add(task_id)
        for dependency in dependencies[task_id]:
            visit(dependency)
        visiting.remove(task_id)
        visited.add(task_id)

    for task_id in dependencies:
        visit(task_id)


def effective_permission(parent_permission: str, role: str) -> str:
    if parent_permission == "full" and ROLE_PERMISSION.get(role) == "full":
        return "full"
    return "default"


def normalize_report(value: Any) -> AgentReportData:
    payload = _as_mapping(value, "report")
    findings = payload.get("findings", [])
    recommendations = payload.get("recommendations", [])
    artifacts = payload.get("artifacts", [])
    if not isinstance(findings, list) or not all(isinstance(item, dict) for item in findings):
        raise ValueError("findings must be a list of objects")
    if not isinstance(recommendations, list) or not all(isinstance(item, str) for item in recommendations):
        raise ValueError("recommendations must be a list of strings")
    if not isinstance(artifacts, list) or not all(isinstance(item, dict) for item in artifacts):
        raise ValueError("artifacts must be a list of objects")
    confidence = payload.get("confidence", 0.0)
    if not isinstance(confidence, (int, float)) or isinstance(confidence, bool) or not 0 <= confidence <= 1:
        raise ValueError("confidence must be between 0 and 1")
    return AgentReportData(
        summary=_safe_report_summary(payload.get("summary")),
        findings=findings[:50],
        recommendations=[item.strip()[:500] for item in recommendations[:50] if item.strip()],
        artifacts=artifacts[:50],
        confidence=float(confidence),
        needs_follow_up=bool(payload.get("needs_follow_up", False)),
    )


def build_report_digest(reports: list[AgentReportData], max_chars: int = 12_000) -> str:
    if max_chars <= 0:
        return ""
    sections: list[str] = []
    for index, report in enumerate(reports, start=1):
        section = f"报告 {index}\n摘要：{report.summary}\n"
        if report.findings:
            section += "发现：" + "；".join(
                str(item.get("title") or item.get("evidence") or "未命名发现")
                for item in report.findings[:10]
            ) + "\n"
        if report.recommendations:
            section += "建议：" + "；".join(report.recommendations[:10]) + "\n"
        sections.append(section)
    digest = "\n".join(sections)
    return digest[:max_chars]


SYNTHESIS_NOTICE = (
    "本轮为汇总阶段：你没有任何可用工具（包括联网搜索和本地工作区工具），"
    "禁止调用任何工具，也不要输出工具调用格式的文本；"
    "请仅基于子 Agent 的结构化报告直接给出最终答复。"
)


def build_synthesis_messages(
    content: str,
    prepared_messages: list[dict[str, Any]] | None,
    report_digest: str,
) -> tuple[str, list[dict[str, Any]] | None]:
    if not report_digest:
        return content, prepared_messages
    detail = f"{SYNTHESIS_NOTICE}\n以下是子 Agent 的结构化报告：\n{report_digest}"
    if prepared_messages:
        return content, [
            *prepared_messages[:-1],
            {"role": "system", "content": detail},
            prepared_messages[-1],
        ]
    return f"{content}\n\n{detail}", None
