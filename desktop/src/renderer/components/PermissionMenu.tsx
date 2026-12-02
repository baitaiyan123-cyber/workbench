import { useApplyPermissionMode } from "../hooks/usePermissionMode";
import { useUi } from "../overlay";
import { Popover } from "./Popover";

export function PermissionMenu({
  anchor,
  onClose,
  onRequestConfirm,
}: {
  anchor: HTMLElement;
  onClose: () => void;
  onRequestConfirm: () => void;
}) {
  const { permissionMode } = useUi();
  const applyPermissionMode = useApplyPermissionMode();
  const isFull = permissionMode === "full";

  const toggle = async () => {
    if (isFull) {
      if (await applyPermissionMode("default")) onClose();
      return;
    }
    onRequestConfirm();
  };

  return (
    <Popover anchor={anchor} width={300} placement="above-start" className="permission-menu" role="menu" onClose={onClose}>
      <p className="permission-menu-copy">
        {isFull
          ? "当前为完全访问权限，终端命令会在系统沙箱中自动执行，文件修改会直接操作你的电脑，请仅在信任当前任务时使用。"
          : "当前为默认权限，文件修改和终端命令会在系统沙箱中执行，并在运行前请求你的允许。"}
      </p>
      <div className="permission-menu-divider" />
      <div className="permission-toggle-row">
        <span className="permission-toggle-label">允许完全访问</span>
        <button
          className={`permission-switch${isFull ? " on" : ""}`}
          type="button"
          role="switch"
          aria-checked={isFull}
          data-toggle-full-access
          aria-label="允许完全访问"
          onClick={() => void toggle()}
        >
          <span className="permission-switch-knob" />
        </button>
        <div className="permission-tooltip">开启后将减少确认步骤，允许 AI 直接执行更多操作。可能涉及敏感操作、文件修改或外部执行</div>
      </div>
    </Popover>
  );
}
