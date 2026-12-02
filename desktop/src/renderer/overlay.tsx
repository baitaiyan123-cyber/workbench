import { createContext, useContext, type ReactNode } from "react";

import type { PermissionMode } from "./types";

export type ModelDialogState = { open: boolean; editingId: string | null };

export type AppView = "chat" | "skills" | "connectors";

export type UiApi = {
  view: AppView;
  openSkillManager: () => void;
  closeSkillManager: () => void;
  openConnectorManager: () => void;
  closeConnectorManager: () => void;
  modelDialog: ModelDialogState;
  openModelDialog: (editingId?: string | null) => void;
  closeModelDialog: () => void;
  permissionMode: PermissionMode;
  setPermissionMode: (mode: PermissionMode) => Promise<PermissionMode>;
};

const UiContext = createContext<UiApi | null>(null);

export function UiProvider({ value, children }: { value: UiApi; children: ReactNode }) {
  return <UiContext.Provider value={value}>{children}</UiContext.Provider>;
}

export function useUi(): UiApi {
  const ui = useContext(UiContext);
  if (!ui) throw new Error("UiContext 未初始化");
  return ui;
}
