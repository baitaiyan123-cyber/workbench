export type ConnectorSource = "remote" | "package";
export type ConnectorTransport = "streamable-http" | "sse" | "stdio";
export type ConnectorStatus = "closed" | "installing" | "starting" | "running" | "stopping" | "start-failed" | "connection-failed";
export type RuntimeKind = "node" | "python" | "unknown";

export type SecretRef = { secretRef: string };
export type ConnectorEnvValue = string | SecretRef;
export type ConnectorHeaderInput = { name: string; value: string; secret?: boolean };

export type ConnectorEnvField = {
  name: string;
  required: boolean;
  secret: boolean;
  defaultValue?: string;
  description?: string;
  source?: "env-example" | "descriptor" | "inferred";
};

export type ConnectorRecord = {
  id: string;
  name: string;
  source: ConnectorSource;
  transport: ConnectorTransport;
  desiredEnabled: boolean;
  createdAt: string;
  updatedAt: string;
  remote?: { url: string; tokenRef?: string; path?: string; headers?: Record<string, ConnectorEnvValue> };
  package?: {
    packagePath: string;
    runtime: RuntimeKind;
    command: string;
    args: string[];
    cwd: string;
    env: Record<string, ConnectorEnvValue>;
    envSchema?: ConnectorEnvField[];
    installState: "not-installed" | "installing" | "ready" | "failed";
    install?: { command: string; args: string[] };
    portEnv?: string;
    path?: string;
    httpPort?: number;
  };
};

export type RemoteConnectorInput = {
  name: string;
  url: string;
  token?: string;
  transport?: Exclude<ConnectorTransport, "stdio">;
  path?: string;
  headers?: ConnectorHeaderInput[];
};

export type RemoteConnectorUpdate = RemoteConnectorInput;

export type PackageConnectorInput = {
  name: string;
  packagePath: string;
  runtime: RuntimeKind;
  transport: ConnectorTransport;
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, ConnectorEnvValue>;
  envSchema?: ConnectorEnvField[];
  install?: { command: string; args: string[] };
  portEnv?: string;
  path?: string;
};

export type ConnectorRuntimeTarget = {
  id: string;
  name: string;
  source: ConnectorSource;
  transport: ConnectorTransport;
  url?: string;
  bearerToken?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  portEnv?: string;
  path?: string;
};

export type ConnectorRuntimeView = {
  connectorId: string;
  status: ConnectorStatus;
  pid?: number;
  port?: number;
  toolCount: number;
  startedAt?: string;
  lastHealthAt?: string;
  lastError?: string;
};
