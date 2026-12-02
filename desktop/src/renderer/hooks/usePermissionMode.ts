import { useCallback } from "react";

import { useUi } from "../overlay";
import { useNotify } from "../store";
import type { PermissionMode } from "../types";

export function useApplyPermissionMode(): (mode: PermissionMode) => Promise<boolean> {
  const { setPermissionMode } = useUi();
  const notify = useNotify();

  return useCallback(async (mode: PermissionMode) => {
    try {
      await setPermissionMode(mode);
      if (mode === "full") {
        notify("warning", "已允许完全访问", "任务将减少确认步骤，请谨慎操作。");
      } else {
        notify("success", "已切换为默认权限", "所有操作将在安全沙箱约束内进行。");
      }
      return true;
    } catch (error) {
      notify("error", "权限设置失败", error instanceof Error ? error.message : "无法保存权限设置");
      return false;
    }
  }, [notify, setPermissionMode]);
}
