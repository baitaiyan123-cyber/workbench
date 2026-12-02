import { useEffect, useMemo, useState } from "react";

import type { McpConfigDiagnostic, McpConfigService } from "../actions";

export type McpJsonEditorProps = {
  source?: string;
  diagnostics?: McpConfigDiagnostic[];
  services?: McpConfigService[];
  serviceName?: string | null;
  onChange?: (source: string) => void;
  onSave?: (source: string) => Promise<{ diagnostics?: McpConfigDiagnostic[] } | void> | { diagnostics?: McpConfigDiagnostic[] } | void;
  onTestService?: (name: string) => Promise<McpConfigService | null> | McpConfigService | null;
  onEnableService?: (name: string) => Promise<unknown> | unknown;
  onDisableService?: (name: string) => Promise<unknown> | unknown;
  onImport?: () => Promise<{ source: string; diagnostics?: McpConfigDiagnostic[] } | null> | { source: string; diagnostics?: McpConfigDiagnostic[] } | null;
  onExport?: (source: string) => Promise<unknown> | unknown;
};

const EMPTY_SOURCE = '{\n  "mcpServers": {}\n}\n';

function syntaxDiagnostic(source: string): McpConfigDiagnostic | null {
  try {
    JSON.parse(source);
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid JSON";
    const position = message.match(/position (\d+)/i);
    const offset = position ? Number(position[1]) : source.length;
    const prefix = source.slice(0, offset);
    const line = prefix.split("\n").length;
    const column = offset - prefix.lastIndexOf("\n");
    return { path: "", message, severity: "error", line, column };
  }
}

function formatSource(source: string): string {
  try {
    return `${JSON.stringify(JSON.parse(source), null, 2)}\n`;
  } catch {
    return source;
  }
}

export function McpJsonEditor({
  source = EMPTY_SOURCE,
  diagnostics = [],
  services = [],
  serviceName = null,
  onChange,
  onSave,
  onTestService,
  onEnableService,
  onDisableService,
  onImport,
  onExport,
}: McpJsonEditorProps) {
  const [value, setValue] = useState(source);
  const [localDiagnostics, setLocalDiagnostics] = useState<McpConfigDiagnostic[]>([]);
  const [testResult, setTestResult] = useState<McpConfigService | null>(null);
  const [busy, setBusy] = useState<"save" | "test" | "enable" | "disable" | "import" | "export" | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setValue(source);
    setLocalDiagnostics([]);
    setSaved(false);
  }, [source]);

  const syntaxError = useMemo(() => syntaxDiagnostic(value), [value]);
  const visibleDiagnostics = value === source ? [...diagnostics, ...localDiagnostics] : localDiagnostics;
  const blockingDiagnostics = visibleDiagnostics.filter((item) => item.severity === "error");
  const selectedName = serviceName ?? services[0]?.name ?? null;
  const selectedService = services.find((service) => service.name === selectedName) ?? null;
  const currentStatus = testResult?.status ?? selectedService?.status;
  const currentToolCount = testResult?.toolCount ?? selectedService?.toolCount;

  const updateValue = (next: string) => {
    setValue(next);
    setSaved(false);
    const nextSyntaxError = syntaxDiagnostic(next);
    setLocalDiagnostics(nextSyntaxError ? [nextSyntaxError] : []);
    onChange?.(next);
  };

  const run = async (kind: NonNullable<typeof busy>, callback: () => Promise<unknown> | unknown) => {
    setBusy(kind);
    try {
      await callback();
    } finally {
      setBusy(null);
    }
  };

  const save = () => run("save", async () => {
    if (!onSave || syntaxError || blockingDiagnostics.length > 0) return;
    const result = await onSave(value);
    const returnedDiagnostics = result && "diagnostics" in result ? result.diagnostics ?? [] : [];
    setLocalDiagnostics(returnedDiagnostics);
    setSaved(returnedDiagnostics.every((item) => item.severity !== "error"));
  });

  const test = () => run("test", async () => {
    if (!selectedName || !onTestService) return;
    setTestResult(await onTestService(selectedName));
  });

  const importConfig = () => run("import", async () => {
    if (!onImport) return;
    const result = await onImport();
    if (!result) return;
    updateValue(result.source);
    setLocalDiagnostics(result.diagnostics ?? []);
  });

  return <section className="mcp-json-editor" aria-label="MCP JSON 编辑器">
    <div className="mcp-editor-toolbar">
      <div className="mcp-editor-status">
        <strong>{selectedName ?? "未选择服务"}</strong>
        {currentStatus ? <span>{currentStatus === "running" ? "运行中" : currentStatus === "closed" ? "已停止" : currentStatus}</span> : null}
        {typeof currentToolCount === "number" ? <span>{currentToolCount} 个工具</span> : null}
        {saved ? <span className="mcp-editor-saved">已保存</span> : null}
      </div>
      <div className="mcp-editor-actions">
        <button type="button" onClick={() => updateValue(formatSource(value))} disabled={Boolean(syntaxError)}>格式化</button>
        <button type="button" onClick={() => void save()} disabled={!onSave || Boolean(syntaxError) || blockingDiagnostics.length > 0 || busy !== null}>保存配置</button>
        <button type="button" onClick={() => void test()} disabled={!selectedName || !onTestService || busy !== null}>测试连接</button>
        {currentStatus === "running"
          ? <button type="button" onClick={() => void run("disable", () => selectedName && onDisableService?.(selectedName))} disabled={!selectedName || !onDisableService || busy !== null}>停止</button>
          : <button type="button" onClick={() => void run("enable", () => selectedName && onEnableService?.(selectedName))} disabled={!selectedName || !onEnableService || busy !== null}>启用</button>}
        <button type="button" onClick={() => void importConfig()} disabled={!onImport || busy !== null}>导入配置</button>
        <button type="button" onClick={() => void run("export", () => onExport?.(value))} disabled={!onExport || busy !== null}>导出配置</button>
      </div>
    </div>
    <textarea
      className="mcp-json-textarea"
      aria-label="MCP JSON 配置"
      spellCheck={false}
      value={value}
      onChange={(event) => updateValue(event.target.value)}
    />
    {syntaxError || visibleDiagnostics.length > 0 ? <div className="mcp-diagnostics" aria-label="配置诊断">
      {syntaxError ? <div className="mcp-diagnostic mcp-diagnostic-error" role="alert">{syntaxError.line}:{syntaxError.column} {syntaxError.message}</div> : null}
      {visibleDiagnostics.map((diagnostic, index) => <div className={`mcp-diagnostic mcp-diagnostic-${diagnostic.severity}`} role={diagnostic.severity === "error" ? "alert" : "status"} key={`${diagnostic.path}-${index}`}>
        {diagnostic.path || "JSON"}{diagnostic.line ? ` · ${diagnostic.line}:${diagnostic.column ?? 1}` : ""} · {diagnostic.message}
      </div>)}
    </div> : <div className="mcp-diagnostics mcp-diagnostics-ok">JSON 配置有效</div>}
  </section>;
}
