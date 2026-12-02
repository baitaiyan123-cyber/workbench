import { useEffect, useMemo, useState } from "react";

import { useDesktopActions, type McpConfigDiagnostic, type McpConfigResponse, type McpConfigService } from "../actions";
import { useUi } from "../overlay";
import { useAppState } from "../store";
import type { ConnectorView } from "../types";
import { ConfirmDialog } from "./ConfirmDialog";
import { ConnectorImportDialog } from "./ConnectorImportDialog";
import { ConnectorLogDialog } from "./ConnectorLogDialog";
import { TerminalIcon } from "./Icons";
import { McpConfigDialog } from "./McpConfigDialog";

function statusLabel(status: ConnectorView["status"]): string {
  return status === "running" ? "运行中" : status === "installing" ? "安装依赖中" : status === "starting" ? "启动中" : status === "stopping" ? "停止中" : status === "start-failed" || status === "connection-failed" ? "启动失败" : "已关闭";
}

function address(connector: ConnectorView): string {
  return connector.remote?.url ?? connector.package?.command ?? connector.url ?? "本地代码包";
}

function emptyConfig(): McpConfigResponse {
  return { path: "mcp.json", source: '{\n  "mcpServers": {}\n}\n', diagnostics: [], services: [], mtimeMs: null };
}

function updateService(services: McpConfigService[], next: McpConfigService): McpConfigService[] {
  return services.some((service) => service.name === next.name)
    ? services.map((service) => service.name === next.name ? { ...service, ...next } : service)
    : [...services, next];
}

function hasConfigErrors(diagnostics: McpConfigDiagnostic[]): boolean {
  return diagnostics.some((diagnostic) => diagnostic.severity === "error");
}

function serviceAddress(service: McpConfigService): string {
  return service.remote?.url ?? service.package?.command ?? service.command ?? "本地代码包配置";
}

function McpConfigServiceCard({
  service,
  selected,
  onSelect,
  onToggle,
}: {
  service: McpConfigService;
  selected: boolean;
  onSelect: () => void;
  onToggle: (enabled: boolean) => void;
}) {
  const status = service.status ?? "closed";
  const packageSource = service.source === "package";
  return <article className={`connector-config-card connector-status-${status}${selected ? " is-selected" : ""}`}>
    <button className="connector-config-card-main" type="button" aria-label={service.name} aria-pressed={selected} onClick={onSelect}>
      <span className="connector-status-dot" aria-hidden="true" />
      <span className="connector-config-card-copy">
        <strong>{service.name}</strong>
        <small>{packageSource ? "mcp.json · 代码包" : "mcp.json · 远程服务"}</small>
        <small>{statusLabel(status)}</small>
      </span>
    </button>
    <div className="connector-config-card-details">
      <span>{service.transport ?? "MCP"}</span>
      <span className="connector-config-card-address" title={serviceAddress(service)}>{serviceAddress(service)}</span>
      {typeof service.toolCount === "number" ? <span>{service.toolCount} 个工具</span> : null}
    </div>
    {service.lastError ? <p className="connector-card-error" title={service.lastError}>{service.lastError}</p> : null}
    <div className="connector-config-card-actions">
      <span className="connector-config-card-status">{statusLabel(status)}</span>
      {status === "running"
        ? <button type="button" onClick={() => onToggle(false)}>停止</button>
        : <button type="button" disabled={status === "starting" || status === "installing" || status === "stopping"} onClick={() => onToggle(true)}>{status === "starting" || status === "installing" ? statusLabel(status) : "启用"}</button>}
    </div>
  </article>;
}

export function ConnectorManager() {
  const { connectors } = useAppState();
  const { closeConnectorManager } = useUi();
  const actions = useDesktopActions();
  const {
    refreshConnectors, getMcpConfig, saveMcpConfig, enableMcpService, disableMcpService,
    importMcpConfig, exportMcpConfig, enableConnector, disableConnector,
  } = actions;
  const [config, setConfig] = useState<McpConfigResponse>(emptyConfig);
  const [selectedService, setSelectedService] = useState<string | null>(null);
  const [configChange, setConfigChange] = useState<number | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [logs, setLogs] = useState<ConnectorView | null>(null);
  const [pendingRemove, setPendingRemove] = useState<ConnectorView | null>(null);
  const jsonServices = useMemo(() => config.services.filter((service) => service.source !== "package"), [config.services]);
  const packageServices = useMemo(() => config.services.filter((service) => service.source === "package"), [config.services]);
  const packageNames = useMemo(() => new Set(packageServices.map((service) => service.name)), [packageServices]);
  const packageConnectors = useMemo(() => connectors.filter((connector) => connector.source === "package" && !packageNames.has(connector.name)), [connectors, packageNames]);
  const [configDialog, setConfigDialog] = useState<"add" | "import" | null>(null);
  const [dialogSource, setDialogSource] = useState("");
  const [dialogDiagnostics, setDialogDiagnostics] = useState<McpConfigDiagnostic[]>([]);

  useEffect(() => {
    let cancelled = false;
    void refreshConnectors().catch(() => undefined);
    void getMcpConfig().then((loaded) => {
      if (cancelled) return;
      setConfig(loaded);
      setSelectedService(loaded.services[0]?.name ?? null);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [getMcpConfig, refreshConnectors]);

  useEffect(() => {
    const api = window.agentDesktop as unknown as { onConnectorConfigChanged?: (listener: (mtimeMs: number | null) => void) => () => void };
    return api.onConnectorConfigChanged?.((mtimeMs) => setConfigChange(mtimeMs));
  }, []);

  const applyConfig = (next: McpConfigResponse) => {
    setConfig(next);
    setSelectedService((current) => next.services.some((service) => service.name === current) ? current : next.services[0]?.name ?? null);
    setConfigChange(null);
  };

  const sourceWithNewService = () => {
    let parsed: { mcpServers?: Record<string, unknown> };
    try { parsed = JSON.parse(config.source) as { mcpServers?: Record<string, unknown> }; } catch { return; }
    const servers = parsed.mcpServers && typeof parsed.mcpServers === "object" ? { ...parsed.mcpServers } : {};
    const base = "new-mcp";
    let name = base;
    let suffix = 2;
    while (Object.prototype.hasOwnProperty.call(servers, name)) name = `${base}-${suffix++}`;
    servers[name] = { type: "streamable-http", url: "https://example.com/mcp" };
    return `${JSON.stringify({ ...parsed, mcpServers: servers }, null, 2)}\n`;
  };

  const openAddDialog = () => {
    const source = sourceWithNewService();
    if (!source) return;
    setDialogSource(source);
    setDialogDiagnostics([]);
    setConfigDialog("add");
  };

  const openImportDialog = () => {
    setDialogSource(config.source);
    setDialogDiagnostics(config.diagnostics);
    setConfigDialog("import");
  };

  const saveConfig = async (source: string) => {
    const result = await saveMcpConfig(source);
    if (!result) return null;
    if (hasConfigErrors(result.diagnostics)) return result;
    const persisted = await getMcpConfig().catch(() => null);
    const next = persisted && persisted.services.length >= result.services.length
      ? persisted
      : { ...config, source, ...result };
    setConfig(next);
    setSelectedService((current) => next.services.some((service) => service.name === current) ? current : next.services[0]?.name ?? null);
    return result;
  };

  const saveDialogConfig = async (source: string) => {
    const result = await saveConfig(source);
    if (result && !hasConfigErrors(result.diagnostics)) {
      setConfigDialog(null);
      setDialogDiagnostics([]);
    }
    return result;
  };

  const toggleService = async (name: string, enabled: boolean) => {
    const result = enabled ? await enableMcpService(name) : await disableMcpService(name);
    const connector = result?.find((item) => item.name === name);
    if (connector) setConfig((current) => ({ ...current, services: updateService(current.services, { name, status: connector.status, toolCount: connector.toolCount, lastError: connector.lastError }) }));
    return result;
  };

  const handleImportConfig = async () => {
    const imported = await importMcpConfig();
    if (!imported?.source) return null;
    return { source: imported.source, diagnostics: imported.diagnostics };
  };

  const closePackageImport = () => {
    setImportOpen(false);
    void getMcpConfig().then(applyConfig).catch(() => undefined);
    void refreshConnectors().catch(() => undefined);
  };

  const confirmRemove = async () => {
    if (!pendingRemove?.id) return;
    const id = pendingRemove.id;
    setPendingRemove(null);
    await actions.removeConnector(id);
  };

  return <main className="connector-manager">
    <header className="connector-manager-header">
      <div className="connector-manager-titlebar"><button className="skill-manager-back" type="button" aria-label="返回聊天" onClick={closeConnectorManager}>←</button><div><h1>连接器管理</h1></div></div>
      <div className="connector-manager-toolbar"><span className="connector-manager-count">{jsonServices.length + packageServices.length + packageConnectors.length} 个连接器</span><button type="button" onClick={openAddDialog}>添加 MCP</button><button type="button" onClick={openImportDialog}>导入配置</button><button className="primary" type="button" onClick={() => setImportOpen(true)}>导入 MCP 代码包</button></div>
    </header>
    <div className="connector-manager-body">
      {configChange !== null ? <div className="connector-config-change" role="status"><span>mcp.json 已在其他位置发生变化。</span><button type="button" onClick={() => void getMcpConfig().then(applyConfig).catch(() => undefined)}>重新加载</button><button type="button" onClick={() => { setConfig((current) => ({ ...current, mtimeMs: configChange })); setConfigChange(null); }}>保留当前修改</button></div> : null}
      <div className="connector-config-list" aria-label="MCP 配置列表">
        {jsonServices.length + packageServices.length + packageConnectors.length === 0 ? <div className="connector-config-empty" role="status"><span className="connector-config-empty-icon"><TerminalIcon /></span><span>暂无数据</span></div> : <div className="connector-config-grid">
          {jsonServices.map((service) => <McpConfigServiceCard key={service.name} service={service} selected={selectedService === service.name} onSelect={() => setSelectedService(service.name)} onToggle={(enabled) => void toggleService(service.name, enabled)} />)}
          {packageServices.map((service) => <McpConfigServiceCard key={service.name} service={service} selected={selectedService === service.name} onSelect={() => setSelectedService(service.name)} onToggle={(enabled) => void toggleService(service.name, enabled)} />)}
          {packageConnectors.map((connector) => {
            const status = connector.status ?? "closed";
            const busy = status === "starting" || status === "stopping" || status === "installing";
            const id = connector.id ?? connector.name;
            return <article className={`connector-card connector-status-${status}`} aria-label={connector.name} key={id}><div className="connector-card-heading"><span className="connector-status-dot" aria-hidden="true" /><div><h2>{connector.name}</h2><span>本地代码包</span></div></div><p className="connector-card-address">{address(connector)}</p><div className="connector-card-meta"><span>{statusLabel(status)}</span>{connector.toolCount ? <span>{connector.toolCount} 个工具</span> : null}</div>{connector.lastError ? <p className="connector-card-error" title={connector.lastError}>{connector.lastError}</p> : null}<div className="connector-card-actions">{status === "running" ? <button type="button" disabled={busy} onClick={() => void disableConnector(id)}>停止</button> : <button type="button" aria-label={`开启 ${connector.name}`} aria-busy={busy} disabled={busy} onClick={() => void enableConnector(id)}>{busy ? <><span className="connector-spinner" aria-hidden="true" />{statusLabel(status)}</> : status === "start-failed" || status === "connection-failed" ? "重试" : "开启"}</button>}<button type="button" onClick={() => setLogs(connector)} title="查看日志">日志</button><button type="button" aria-label={`删除 ${connector.name}`} onClick={() => setPendingRemove(connector)}>删除</button></div></article>;
          })}
        </div>}
      </div>
    </div>
    {configDialog ? <McpConfigDialog title={configDialog === "add" ? "添加 MCP 服务" : "导入 MCP 配置"} configPath={config.path} configStatus={config.diagnostics.some((item) => item.severity === "error") ? "有错误" : "已加载"} source={dialogSource} diagnostics={dialogDiagnostics} services={config.services} onSave={saveDialogConfig} onImport={configDialog === "import" ? handleImportConfig : undefined} onExport={(source) => exportMcpConfig(source)} onClose={() => setConfigDialog(null)} /> : null}
    {importOpen ? <ConnectorImportDialog onClose={closePackageImport} /> : null}
    {logs?.id ? <ConnectorLogDialog connectorId={logs.id} name={logs.name} error={logs.lastError} onClose={() => setLogs(null)} /> : null}
    {pendingRemove ? <ConfirmDialog title="删除连接器" description={`确定删除连接器“${pendingRemove.name}”吗？删除后将无法在消息中使用该连接器。`} confirmLabel="确认删除" danger onConfirm={() => void confirmRemove()} onCancel={() => setPendingRemove(null)} /> : null}
  </main>;
}
