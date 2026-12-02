import { useCallback, useEffect, useReducer, useState } from "react";

import { useDesktopActions } from "./actions";
import { AppShell } from "./components/AppShell";
import { ModelDialog } from "./components/ModelDialog";
import { useAgentEvents } from "./hooks/useAgentEvents";
import { UiProvider, type AppView, type ModelDialogState, type UiApi } from "./overlay";
import { initialState, reduce, type Notice } from "./state";
import { AppProviders, useDispatch, type NotifyFn } from "./store";
import type { PermissionMode } from "./types";

function Bootstrap() {
  const dispatch = useDispatch();
  const actions = useDesktopActions();
  useAgentEvents(dispatch);
  const refreshConversations = actions.refreshConversationsSafely;
  const refreshConnectors = actions.refreshConnectors;

  useEffect(() => {
    let cancelled = false;
    void window.agentDesktop.getAuthState().then(({ authenticated, email }) => {
      if (cancelled) return;
      dispatch({ type: authenticated ? "auth.logged_in" : "auth.logged_out", email });
      if (authenticated) refreshConversations();
      void refreshConnectors().catch(() => undefined);
    }).catch(() => undefined);
    void window.agentDesktop.listModels().then((list) => {
      if (!cancelled) dispatch({ type: "models.loaded", ...list });
    }).catch(() => undefined);
    void window.agentDesktop.listInstalledSkills().then((skills) => {
      if (!cancelled) dispatch({ type: "skills.loaded", skills });
    }).catch(() => undefined);
    window.agentDesktop.ready();
    return () => {
      cancelled = true;
    };
  }, [dispatch, refreshConversations, refreshConnectors]);

  return null;
}

export function AppRoot() {
  const [state, dispatch] = useReducer(reduce, initialState);
  const [view, setView] = useState<AppView>("chat");
  const [modelDialog, setModelDialog] = useState<ModelDialogState>({ open: false, editingId: null });
  const [permissionMode, setPermissionModeState] = useState<PermissionMode>("default");

  const notify = useCallback<NotifyFn>((kind: Notice["kind"], title: string, message: string) => {
    dispatch({ type: "ui.notice.add", notice: { id: crypto.randomUUID(), kind, title, message } });
  }, [dispatch]);

  const openSkillManager = useCallback(() => setView("skills"), []);
  const closeSkillManager = useCallback(() => setView("chat"), []);
  const openConnectorManager = useCallback(() => setView("connectors"), []);
  const closeConnectorManager = useCallback(() => setView("chat"), []);

  const openModelDialog = useCallback((editingId: string | null = null) => {
    setModelDialog({ open: true, editingId });
  }, []);

  const closeModelDialog = useCallback(() => {
    setModelDialog({ open: false, editingId: null });
  }, []);

  const setPermissionMode = useCallback(async (mode: PermissionMode): Promise<PermissionMode> => {
    const saved = await window.agentDesktop.setPermissionMode(mode);
    setPermissionModeState(saved);
    return saved;
  }, []);

  useEffect(() => {
    void window.agentDesktop.getPermissionMode().then(setPermissionModeState).catch(() => undefined);
  }, []);

  const ui: UiApi = {
    view,
    openSkillManager,
    closeSkillManager,
    openConnectorManager,
    closeConnectorManager,
    modelDialog,
    openModelDialog,
    closeModelDialog,
    permissionMode,
    setPermissionMode,
  };

  return (
    <UiProvider value={ui}>
      <AppProviders state={state} dispatch={dispatch} notify={notify}>
        <Bootstrap />
        <AppShell />
        <ModelDialog />
      </AppProviders>
    </UiProvider>
  );
}
