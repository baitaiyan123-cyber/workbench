export type MessagePart =
  | { type: "markdown"; content: string }
  | { type: "code"; language: string; content: string }
  | {
      type: "table";
      columns: string[];
      rows: Array<Array<string | number | null>>;
    }
  | {
      type: "chart";
      chartType: "line" | "bar" | "pie";
      title?: string;
      categories: string[];
      series: Array<{
        name: string;
        values: number[];
      }>;
    }
  | { type: "image"; url: string; alt?: string; width?: number; height?: number }
  | {
      type: "file";
      artifactId: string;
      name: string;
      mimeType?: string;
      size?: number;
    }
  | { type: "citation"; citationId: string; title: string; url: string; snippet?: string };

export type MessageEnvelope = {
  version: 1;
  parts: MessagePart[];
};

export type WorkspaceView = {
  workspaceId: string;
  displayName: string;
  root?: string;
  rootFingerprint: string;
};

export type RendererEvent = Record<string, unknown> & { type: string };

export type ModelView = {
  id: string;
  name: string;
  provider: string;
  baseUrl: string;
  model: string;
  contextWindowTokens: number;
};

export type ModelSaveInput = {
  name: string;
  provider: string;
  baseUrl: string;
  model: string;
  contextWindowTokens: number;
  apiKey: string;
};

export type ModelList = {
  activeModelId: string | null;
  models: ModelView[];
};

export type ProviderModelCatalog = {
  id: string;
  label: string;
  baseUrl: string;
};

export type ModelCatalogResponse = {
  providers: ProviderModelCatalog[];
  error: string | null;
};

export type PermissionMode = "default" | "full";

export type ConnectorView = {
  id?: string;
  name: string;
  url?: string;
  source?: "remote" | "package";
  transport?: "streamable-http" | "sse" | "stdio";
  desiredEnabled?: boolean;
  status?: "closed" | "installing" | "starting" | "running" | "stopping" | "start-failed" | "connection-failed";
  toolCount?: number;
  lastError?: string;
  remote?: { url: string; path?: string };
  package?: { packagePath: string; runtime: "node" | "python" | "unknown"; command: string; args: string[]; cwd: string; env: Record<string, string>; envSchema?: ConnectorPackageEnvField[]; installState: string; install?: { command: string; args: string[] }; portEnv?: string; path?: string };
  runtime?: Record<string, unknown> | null;
};

export type ConnectorHeaderInput = { name: string; value: string; secret?: boolean };

export type McpConfigDiagnostic = {
  path: string;
  message: string;
  severity: "error" | "warning";
  line?: number;
  column?: number;
};

export type McpConfigResult = {
  path: string;
  source: string;
  diagnostics: McpConfigDiagnostic[];
  services: ConnectorView[];
  mtimeMs: number | null;
};

export type ConnectorPackageCandidate = {
  transport: "stdio" | "streamable-http";
  command: string;
  args: string[];
  cwd: string;
  portEnv?: string;
  path?: string;
  confidence: "high" | "medium" | "low";
  reason: string;
};

export type ConnectorPackageEnvField = {
  name: string;
  required: boolean;
  secret: boolean;
  defaultValue?: string;
  description?: string;
  source?: "env-example" | "descriptor" | "inferred";
};

export type ConnectorPackageAnalysis = {
  runtime: "node" | "python" | "unknown";
  candidates: ConnectorPackageCandidate[];
  env: ConnectorPackageEnvField[];
  install: { command: string; args: string[] } | null;
  build: { command: string; args: string[] } | null;
};

export type SkillView = {
  slug: string;
  name: string;
  description: string;
  version: string | null;
  source: "skillhub" | "local";
  enabled: boolean;
  installedAt: string;
};

export type MarketSkillView = {
  slug: string;
  name: string;
  description: string;
  downloads: number;
  category: string;
  version: string | null;
};

export type SkillMarketQuery = {
  keyword?: string;
  category?: string;
  page?: number;
  pageSize?: number;
};

export type SkillCategoryView = {
  key: string;
  name: string;
};

export type SkillImportResult = {
  imported: SkillView | null;
  skills: SkillView[];
};

export type TimelineProgressItem = {
  stage: string;
  status: string;
  title: string;
  summary: string;
  tool?: string | null;
  request_id?: string | null;
  step_id?: string | null;
  result_id?: string | null;
  result_chars?: number | null;
  command?: string | null;
  exit_code?: number | null;
  output?: string | null;
  source?: string | null;
  connector_id?: string | null;
  connector_name?: string | null;
  transport?: string | null;
  duration_ms?: number | null;
  error_code?: string | null;
  retryable?: boolean | null;
};

export type TimelineRun = {
  run_id: string;
  parent_run_id?: string | null;
  role?: string;
  depth?: number;
  status: string;
  parts: MessagePart[];
  progress: TimelineProgressItem[];
  reasoning: Record<string, string>;
  duration_ms?: number | null;
  collaboration?: CollaborationState | null;
};

export type ConversationTimeline = {
  runs: TimelineRun[];
};

export type ExecutionMode = "single" | "auto";

export type CollaborationTask = {
  id: string;
  parent_run_id?: string;
  child_run_id?: string | null;
  title: string;
  instruction?: string;
  role: string;
  status: string;
  priority?: number;
  depends_on?: string[];
  error_message?: string | null;
  summary?: string;
  latestProgress?: CollaborationProgress;
  recentProgress?: CollaborationProgress[];
  toolCount?: number;
};

export type CollaborationProgress = {
  stage: string;
  status: string;
  title: string;
  summary: string;
  tool?: string;
  durationMs?: number;
};

export type CollaborationReport = {
  child_run_id: string;
  summary: string;
  findings: Array<Record<string, unknown>>;
  recommendations: string[];
  artifacts: Array<Record<string, unknown>>;
  confidence: number;
  needs_follow_up: boolean;
};

export type CollaborationState = {
  parentRunId: string;
  status: string;
  reason?: string;
  tasks: CollaborationTask[];
  reports: CollaborationReport[];
};

export type AgentDesktopApi = {
  ready: () => void;
  chooseWorkspace: () => Promise<WorkspaceView | null>;
  getWorkspace: () => Promise<WorkspaceView | null>;
  getWorkspaceById: (workspaceId: string) => Promise<WorkspaceView | null>;
  activateWorkspace: (workspaceId: string | null) => Promise<void>;
  getAuthState: () => Promise<{ authenticated: boolean; email?: string | null }>;
  login: (input: { email: string; password: string }) => Promise<{ id: string; email: string }>;
  register: (input: { email: string; password: string }) => Promise<{ id: string; email: string }>;
  logout: () => Promise<void>;
  ensureConversation: (workspaceId: string | null) => Promise<string>;
  listConversations: () => Promise<Array<{
    id: string;
    title: string | null;
    updated_at: string;
    workspace_id: string | null;
    last_input_tokens: number;
    last_output_tokens: number;
    context_window_tokens: number;
    context_usage_ratio: number;
    compression_count: number;
  }>>;
  getConversationMessages: (conversationId: string) => Promise<Array<{ id: string; run_id: string | null; role: "user" | "assistant" | "system"; parts: MessagePart[] }>>;
  getConversationTimeline: (conversationId: string) => Promise<ConversationTimeline>;
  renameConversation: (conversationId: string, title: string) => Promise<void>;
  deleteConversation: (conversationId: string) => Promise<void>;
  listModels: () => Promise<ModelList>;
  listModelCatalog: () => Promise<ModelCatalogResponse>;
  saveModel: (input: ModelSaveInput) => Promise<ModelList>;
  updateModel: (modelId: string, input: ModelSaveInput) => Promise<ModelList>;
  activateModel: (modelId: string | null) => Promise<ModelList>;
  deleteModel: (modelId: string) => Promise<ModelList>;
  testModel: (input: { baseUrl: string; apiKey: string; modelId?: string }) => Promise<{ ok: boolean; message: string; models?: string[] }>;
  getPermissionMode: () => Promise<PermissionMode>;
  setPermissionMode: (mode: PermissionMode) => Promise<PermissionMode>;
  listMarketSkills: (query: SkillMarketQuery) => Promise<{ skills: MarketSkillView[]; total: number }>;
  listSkillCategories: () => Promise<SkillCategoryView[]>;
  getMarketSkill: (slug: string) => Promise<MarketSkillView>;
  installSkill: (slug: string) => Promise<SkillView[]>;
  listInstalledSkills: () => Promise<SkillView[]>;
  setSkillEnabled: (slug: string, enabled: boolean) => Promise<SkillView[]>;
  uninstallSkill: (slug: string) => Promise<SkillView[]>;
  importCustomSkill: () => Promise<SkillImportResult>;
  importCustomZip: () => Promise<SkillImportResult>;
  importSkillPath: (path: string) => Promise<SkillImportResult>;
  getPathForFile: (file: File) => string;
  artifactDownload: (workspaceId: string | null, path: string) => Promise<ArrayBuffer>;
  getSkillContent: (slug: string) => Promise<{ content: string }>;
  getMarketSkillContent: (slug: string) => Promise<{ content: string }>;
  getSkillSelection: (conversationId: string) => Promise<string[]>;
  setSkillSelection: (conversationId: string, slugs: string[]) => Promise<void>;
  getMcpConfig?: () => Promise<McpConfigResult>;
  saveMcpConfig?: (input: string | { source: string }) => Promise<{ diagnostics: McpConfigDiagnostic[]; services: ConnectorView[]; mtimeMs: number | null }>;
  testMcpService?: (name: string) => Promise<Record<string, unknown>>;
  enableMcpService?: (name: string) => Promise<ConnectorView[]>;
  disableMcpService?: (name: string) => Promise<ConnectorView[]>;
  testMcpConfigService?: (name: string) => Promise<Record<string, unknown>>;
  enableMcpConfigService?: (name: string) => Promise<ConnectorView[]>;
  disableMcpConfigService?: (name: string) => Promise<ConnectorView[]>;
  importMcpConfig?: () => Promise<{ source: string | null; diagnostics: McpConfigDiagnostic[]; path?: string; services?: ConnectorView[]; mtimeMs?: number | null }>;
  exportMcpConfig?: (input?: { source: string }) => Promise<{ path: string } | null>;
  setMcpSecret?: (ref: string, value: string) => Promise<{ ref: string }>;
  onConnectorConfigChanged: (listener: (mtimeMs: number | null) => void) => () => void;
  listConnectors: () => Promise<ConnectorView[]>;
  importConnectorPackage: () => Promise<{ analysisId: string | null; analysis: ConnectorPackageAnalysis | null }>;
  confirmConnectorImport: (input: { analysisId: string; name: string; candidate: ConnectorPackageCandidate; env?: Record<string, string>; envMeta?: ConnectorPackageEnvField[] }) => Promise<unknown>;
  addConnector: (input: { name: string; url: string; transport?: "streamable-http" | "sse"; path?: string; token?: string; headers?: ConnectorHeaderInput[] } | string, url?: string) => Promise<ConnectorView[]>;
  updateConnector: (id: string, input: { name: string; url: string; transport?: "streamable-http" | "sse"; path?: string; token?: string; headers?: ConnectorHeaderInput[] } | string, url?: string) => Promise<ConnectorView[]>;
  enableConnector: (id: string) => Promise<ConnectorView[]>;
  disableConnector: (id: string) => Promise<ConnectorView[]>;
  removeConnector: (id: string) => Promise<ConnectorView[]>;
  getConnectorLogs: (id: string) => Promise<string[]>;
  getConnectorSelection: (conversationId: string) => Promise<string[]>;
  setConnectorSelection: (conversationId: string, ids: string[]) => Promise<void>;
  sendMessage: (input: { conversationId: string; content: string; executionMode?: ExecutionMode; skillSlugs?: string[] | null; connectorIds?: string[] | null; connectorNames?: string[] | null }) => Promise<{ id: string; status: string }>;
  subscribeRun: (runId: string) => Promise<boolean>;
  getPendingApproval: (runId: string) => Promise<RendererEvent | null>;
  cancelRun: (runId: string) => Promise<unknown>;
  decideCollaboration: (runId: string, accepted: boolean) => Promise<unknown>;
  retryCollaborationTask: (runId: string, taskId: string) => Promise<unknown>;
  approveWorkspaceChange: (requestId: string) => Promise<unknown>;
  rejectWorkspaceChange: (requestId: string) => Promise<void>;
  onAgentEvent: (listener: (event: RendererEvent) => void) => () => void;
  onFullscreenChange: (listener: (fullscreen: boolean) => void) => () => void;
  openHtmlPreview: (html: string) => Promise<void>;
};

declare global {
  interface Window {
    agentDesktop: AgentDesktopApi;
  }
}
