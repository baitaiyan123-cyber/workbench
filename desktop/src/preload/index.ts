import { contextBridge, ipcRenderer, webUtils } from "electron";

export type RendererEvent = Record<string, unknown> & { type: string };

export function createRendererApi(renderer = ipcRenderer) {
  return {
    ready: () => renderer.send("renderer:ready"),
    chooseWorkspace: () => renderer.invoke("workspace:choose"),
    getWorkspace: () => renderer.invoke("workspace:get"),
    getWorkspaceById: (workspaceId: string) => renderer.invoke("workspace:get-by-id", workspaceId),
    activateWorkspace: (workspaceId: string | null) => renderer.invoke("workspace:activate", workspaceId),
    getAuthState: () => renderer.invoke("auth:state"),
    login: (input: { email: string; password: string }) => renderer.invoke("auth:login", input),
    register: (input: { email: string; password: string }) => renderer.invoke("auth:register", input),
    logout: () => renderer.invoke("auth:logout"),
    ensureConversation: (workspaceId: string | null) => renderer.invoke("conversation:ensure", workspaceId),
    listConversations: () => renderer.invoke("conversation:list"),
    getConversationMessages: (conversationId: string) => renderer.invoke("conversation:messages", conversationId),
    getConversationTimeline: (conversationId: string) => renderer.invoke("conversation:timeline", conversationId),
    renameConversation: (conversationId: string, title: string) => renderer.invoke("conversation:rename", conversationId, title),
    deleteConversation: (conversationId: string) => renderer.invoke("conversation:delete", conversationId),
    listModels: () => renderer.invoke("models:list"),
    listModelCatalog: () => renderer.invoke("models:catalog"),
    saveModel: (input: { name: string; provider: string; baseUrl: string; model: string; contextWindowTokens: number; apiKey: string }) => renderer.invoke("models:save", input),
    updateModel: (modelId: string, input: { name: string; provider: string; baseUrl: string; model: string; contextWindowTokens: number; apiKey: string }) => renderer.invoke("models:update", modelId, input),
    activateModel: (modelId: string | null) => renderer.invoke("models:activate", modelId),
    deleteModel: (modelId: string) => renderer.invoke("models:delete", modelId),
    testModel: (input: { baseUrl: string; apiKey: string; modelId?: string }) => renderer.invoke("models:test", input),
    getPermissionMode: () => renderer.invoke("permission:get"),
    setPermissionMode: (mode: "default" | "full") => renderer.invoke("permission:set", mode),
    listMarketSkills: (query: { keyword?: string; category?: string; page?: number; pageSize?: number }) =>
      renderer.invoke("skills:market-list", query),
    listSkillCategories: () => renderer.invoke("skills:categories"),
    getMarketSkill: (slug: string) => renderer.invoke("skills:market-detail", slug),
    installSkill: (slug: string) => renderer.invoke("skills:install", slug),
    listInstalledSkills: () => renderer.invoke("skills:installed"),
    setSkillEnabled: (slug: string, enabled: boolean) => renderer.invoke("skills:toggle", slug, enabled),
    uninstallSkill: (slug: string) => renderer.invoke("skills:uninstall", slug),
    importCustomSkill: () => renderer.invoke("skills:import-custom"),
    importCustomZip: () => renderer.invoke("skills:import-zip"),
    importSkillPath: (path: string) => renderer.invoke("skills:import-path", path),
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
    artifactDownload: (workspaceId: string | null, path: string): Promise<ArrayBuffer> =>
      renderer.invoke("artifact:download", workspaceId, path),
    getMarketSkillContent: (slug: string) => renderer.invoke("skills:market-content", slug),
    getSkillContent: (slug: string) => renderer.invoke("skills:content", slug),
    getSkillSelection: (conversationId: string) => renderer.invoke("skills:selection-get", conversationId),
    setSkillSelection: (conversationId: string, slugs: string[]) =>
      renderer.invoke("skills:selection-set", conversationId, slugs),
    getMcpConfig: () => renderer.invoke("connectors:config-get"),
    saveMcpConfig: (input: string | { source: string }) => renderer.invoke("connectors:config-save", typeof input === "string" ? { source: input } : input),
    testMcpService: (name: string) => renderer.invoke("connectors:config-test", { name }),
    enableMcpService: (name: string) => renderer.invoke("connectors:config-enable", { name }),
    disableMcpService: (name: string) => renderer.invoke("connectors:config-disable", { name }),
    testMcpConfigService: (name: string) => renderer.invoke("connectors:config-test", { name }),
    enableMcpConfigService: (name: string) => renderer.invoke("connectors:config-enable", { name }),
    disableMcpConfigService: (name: string) => renderer.invoke("connectors:config-disable", { name }),
    importMcpConfig: () => renderer.invoke("connectors:config-import"),
    exportMcpConfig: (input?: { source: string }) => renderer.invoke("connectors:config-export", input),
    setMcpSecret: (ref: string, value: string) => renderer.invoke("connectors:config-secret-set", { ref, value }),
    onConnectorConfigChanged: (listener: (mtimeMs: number | null) => void) => {
      const handler = (_event: unknown, value: RendererEvent) => {
        if (value?.type !== "connector.config-changed") return;
        listener(typeof value.mtimeMs === "number" ? value.mtimeMs : null);
      };
      renderer.on("agent:event", handler);
      return () => renderer.removeListener("agent:event", handler);
    },
    listConnectors: () => renderer.invoke("connectors:runtime-list"),
    importConnectorPackage: () => renderer.invoke("connectors:import-package"),
    confirmConnectorImport: (input: unknown) => renderer.invoke("connectors:import-confirm", input),
    addConnector: (input: unknown, url?: string) => renderer.invoke("connectors:add-remote", typeof input === "string" ? { name: input, url } : input),
    updateConnector: (id: string, input: unknown, url?: string) => renderer.invoke("connectors:update", id, typeof input === "string" ? { name: input, url } : input),
    enableConnector: (id: string) => renderer.invoke("connectors:enable", id),
    disableConnector: (id: string) => renderer.invoke("connectors:disable", id),
    removeConnector: (id: string) => renderer.invoke("connectors:remove", id),
    getConnectorLogs: (id: string) => renderer.invoke("connectors:logs", id),
    getConnectorSelection: (conversationId: string) => renderer.invoke("connectors:selection-get", conversationId),
    setConnectorSelection: (conversationId: string, ids: string[]) =>
      renderer.invoke("connectors:selection-set", conversationId, ids),
    sendMessage: (input: { conversationId: string; content: string; executionMode?: "single" | "auto"; skillSlugs?: string[] | null; connectorIds?: string[] | null; connectorNames?: string[] | null }) =>
      renderer.invoke("agent:send", input),
    subscribeRun: (runId: string) => renderer.invoke("agent:subscribe", runId),
    getPendingApproval: (runId: string) => renderer.invoke("agent:pending-approval", runId),
    cancelRun: (runId: string) => renderer.invoke("agent:cancel", runId),
    decideCollaboration: (runId: string, accepted: boolean) => renderer.invoke("agent:collaboration-decision", runId, accepted),
    retryCollaborationTask: (runId: string, taskId: string) => renderer.invoke("agent:collaboration-retry", runId, taskId),
    approveWorkspaceChange: (requestId: string) => renderer.invoke("tool:approve", requestId),
    rejectWorkspaceChange: (requestId: string) => renderer.invoke("tool:reject", requestId),
    onAgentEvent: (listener: (event: RendererEvent) => void) => {
      const handler = (_event: unknown, value: RendererEvent) => listener(value);
      renderer.on("agent:event", handler);
      return () => renderer.removeListener("agent:event", handler);
    },
    openHtmlPreview: (html: string) => renderer.invoke("preview:html", html),
    onFullscreenChange: (listener: (fullscreen: boolean) => void) => {
      const handler = (_event: unknown, value: boolean) => listener(value);
      renderer.on("window:fullscreen", handler);
      return () => renderer.removeListener("window:fullscreen", handler);
    },
  };
}

contextBridge.exposeInMainWorld("agentDesktop", createRendererApi());
