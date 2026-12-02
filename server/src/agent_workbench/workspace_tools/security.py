import posixpath

MAX_COMMAND_CHARS = 8192
DEFAULT_TIMEOUT_MS = 30000
MIN_TIMEOUT_MS = 1000
MAX_TIMEOUT_MS = 300000


def validate_command(command: str) -> str:
    if not isinstance(command, str) or not command.strip():
        raise ValueError("命令不能为空")
    if "\x00" in command:
        raise ValueError("命令包含非法字符")
    if len(command) > MAX_COMMAND_CHARS:
        raise ValueError("命令过长")
    return command


def validate_timeout(timeout_ms: int | None) -> int:
    if timeout_ms is None:
        return DEFAULT_TIMEOUT_MS
    try:
        parsed = int(timeout_ms)
    except (TypeError, ValueError) as exc:
        raise ValueError("超时时间无效") from exc
    return max(MIN_TIMEOUT_MS, min(MAX_TIMEOUT_MS, parsed))


def validate_relative_path(path: str, allow_root: bool = True) -> str:
    if not isinstance(path, str) or "\x00" in path:
        raise ValueError("非法工作区路径")
    normalized_input = path.replace("\\", "/")
    if normalized_input.startswith("/") or (len(normalized_input) >= 2 and normalized_input[1] == ":"):
        raise ValueError("非法工作区路径")
    normalized = posixpath.normpath(normalized_input or ".")
    if normalized in {"", "."}:
        if allow_root:
            return "."
        raise ValueError("非法工作区路径")
    if normalized == ".." or normalized.startswith("../"):
        raise ValueError("非法工作区路径")
    return normalized

