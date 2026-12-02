import type { McpConfigDiagnostic, McpConfigResponse, McpConfigService } from "../actions";
import { McpJsonEditor } from "./McpJsonEditor";

type McpConfigDialogProps = {
  title: string;
  configPath: string;
  configStatus: string;
  source: string;
  diagnostics: McpConfigDiagnostic[];
  services: McpConfigService[];
  serviceName?: string | null;
  onSave: (source: string) => Promise<Pick<McpConfigResponse, "diagnostics" | "services" | "mtimeMs"> | null>;
  onImport?: () => Promise<{ source: string; diagnostics?: McpConfigDiagnostic[] } | null>;
  onExport?: (source: string) => Promise<unknown>;
  onClose: () => void;
};

export function McpConfigDialog({
  title,
  configPath,
  configStatus,
  source,
  diagnostics,
  services,
  serviceName,
  onSave,
  onImport,
  onExport,
  onClose,
}: McpConfigDialogProps) {
  return <div className="connector-dialog-backdrop">
    <div className="mcp-config-dialog" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
      <header className="connector-dialog-header">
        <div>
          <h2>{title}</h2>
          <p className="mcp-config-dialog-note">修改内容会在点击“保存配置”后写入本机 mcp.json。</p>
        </div>
        <button type="button" aria-label="关闭" onClick={onClose}>×</button>
      </header>
      <div className="connector-config-filebar mcp-config-dialog-filebar"><span>mcp.json</span><code>{configPath}</code><span>{configStatus}</span></div>
      <McpJsonEditor
        source={source}
        diagnostics={diagnostics}
        services={services}
        serviceName={serviceName}
        onSave={async (nextSource) => {
          const result = await onSave(nextSource);
          return result ?? undefined;
        }}
        onImport={onImport}
        onExport={onExport}
      />
    </div>
  </div>;
}
