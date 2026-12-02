import { useState } from "react";
import { useDesktopActions } from "../actions";
import type { ConnectorPackageAnalysis, ConnectorPackageCandidate, ConnectorPackageEnvField } from "../types";
import { Select } from "./Select";

type EditableEnvField = ConnectorPackageEnvField & { id: string; value: string };

function editableEnvFields(fields: ConnectorPackageEnvField[]): EditableEnvField[] {
  return fields.map((item, index) => ({ ...item, id: `env-${index}`, value: item.defaultValue ?? "" }));
}

export function ConnectorImportDialog({ onClose }: { onClose: () => void }) {
  const { importConnectorPackage, confirmConnectorImport } = useDesktopActions();
  const [analysisId, setAnalysisId] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<ConnectorPackageAnalysis | null>(null);
  const [candidate, setCandidate] = useState<ConnectorPackageCandidate | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [draftCandidate, setDraftCandidate] = useState<ConnectorPackageCandidate | null>(null);
  const [name, setName] = useState("");
  const [envFields, setEnvFields] = useState<EditableEnvField[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chooseZip = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await importConnectorPackage();
      if (!result) return;
      setAnalysisId(result.analysisId);
      setAnalysis(result.analysis);
      setCandidate(result.analysis.candidates[0] ?? null);
      setDraftCandidate(result.analysis.candidates[0] ?? null);
      setEnvFields(editableEnvFields(result.analysis.env));
      setName(result.analysis.runtime === "python" ? "Python MCP" : "本地 MCP");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法分析连接器 ZIP 文件");
    } finally {
      setBusy(false);
    }
  };
  const updateEnvField = (index: number, patch: Partial<EditableEnvField>) => setEnvFields((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item));
  const addEnvField = () => setEnvFields((current) => [...current, { id: crypto.randomUUID(), name: "", required: false, secret: false, value: "" }]);
  const removeEnvField = (index: number) => setEnvFields((current) => current.filter((_item, itemIndex) => itemIndex !== index));
  const effectiveCandidate = advancedOpen ? draftCandidate : candidate;
  const confirm = async () => {
    if (!analysisId || !effectiveCandidate || !effectiveCandidate.command.trim() || !name.trim() || busy) return;
    setBusy(true);
    const env = Object.fromEntries(envFields.filter((item) => item.name.trim()).map((item) => [item.name.trim(), item.value]));
    const envMeta = envFields.filter((item) => item.name.trim()).map(({ id: _id, value: _value, ...item }) => ({ ...item, name: item.name.trim() }));
    const ok = await confirmConnectorImport({ analysisId, name: name.trim(), candidate: effectiveCandidate, env, envMeta });
    setBusy(false);
    if (ok) onClose();
  };
  const missingRequiredEnv = envFields.filter((item) => item.required && (!item.name.trim() || !item.value.trim())).map((item) => item.name.trim() || "未命名变量");
  return <div className="connector-dialog-backdrop">
    <div className="connector-import-dialog" role="dialog" aria-modal="true" aria-label="导入 MCP 代码包" onClick={(event) => event.stopPropagation()}>
      <header className="connector-dialog-header"><h2>导入 MCP 代码包</h2><button type="button" aria-label="关闭" onClick={onClose}>×</button></header>
      {!analysis ? <>
        <div className="connector-import-intro">
          <strong>选择一个 MCP ZIP 代码包</strong>
          <span>仅支持 ZIP 文件。压缩包内可以包含 package.json、pyproject.toml、requirements.txt 或启动脚本。</span>
          <span>导入时会自动忽略 .env、.git、.venv、node_modules 和 Python 缓存目录，开启时再按依赖文件安装。</span>
        </div>
        {error ? <div className="connector-import-error" role="alert">{error}</div> : null}
        <button className="connector-import-select" type="button" disabled={busy} onClick={() => void chooseZip()}>{busy ? "正在检查 ZIP 文件…" : error ? "重新选择 ZIP 文件" : "选择 ZIP 文件"}</button>
      </> : <>
        <div className="connector-import-step"><span>1</span><strong>文件检查</strong><span>{analysis.runtime} · 已识别 {analysis.candidates.length} 个启动候选</span></div>
        <label className="connector-field"><span>连接器名称</span><input aria-label="连接器名称" value={name} onChange={(event) => setName(event.target.value)} /></label>
        <div className="connector-import-step"><span>2</span><strong>运行配置</strong></div>
        <label className="connector-field"><span>启动候选</span><Select ariaLabel="启动候选" value={candidate ? JSON.stringify(candidate) : ""} options={analysis.candidates.map((item) => ({ value: JSON.stringify(item), label: `${item.command || "需要手动填写"} ${item.args.join(" ")} · ${item.confidence}` }))} onChange={(value) => { const selected = analysis.candidates.find((item) => JSON.stringify(item) === value) ?? null; setCandidate(selected); if (advancedOpen) setDraftCandidate(selected); }} /></label>
        <button className="connector-advanced-toggle" type="button" onClick={() => { setAdvancedOpen((open) => !open); if (!advancedOpen) setDraftCandidate(candidate); }}>{advancedOpen ? "收起高级启动配置" : "高级启动配置"}</button>
        {advancedOpen && draftCandidate ? <div className="connector-advanced-panel">
          <label className="connector-field"><span>传输方式</span><Select ariaLabel="传输方式" value={draftCandidate.transport} options={[{ value: "stdio", label: "stdio" }, { value: "streamable-http", label: "本地 Streamable HTTP" }]} onChange={(value) => setDraftCandidate((current) => current ? { ...current, transport: value as ConnectorPackageCandidate["transport"] } : current)} /></label>
          <label className="connector-field"><span>启动命令</span><input aria-label="启动命令" value={draftCandidate.command} onChange={(event) => setDraftCandidate((current) => current ? { ...current, command: event.target.value } : current)} /></label>
          <label className="connector-field"><span>启动参数</span><textarea aria-label="启动参数" rows={4} value={draftCandidate.args.join("\n")} onChange={(event) => setDraftCandidate((current) => current ? { ...current, args: event.target.value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean) } : current)} /></label>
          <label className="connector-field"><span>工作目录</span><input aria-label="工作目录" value={draftCandidate.cwd} onChange={(event) => setDraftCandidate((current) => current ? { ...current, cwd: event.target.value } : current)} /></label>
          {draftCandidate.transport === "streamable-http" ? <>
            <label className="connector-field"><span>端口环境变量名</span><input aria-label="端口环境变量名" value={draftCandidate.portEnv ?? ""} onChange={(event) => setDraftCandidate((current) => current ? { ...current, portEnv: event.target.value } : current)} placeholder="例如 PORT" /></label>
            <label className="connector-field"><span>MCP 路径</span><input aria-label="MCP 路径" value={draftCandidate.path ?? "/mcp"} onChange={(event) => setDraftCandidate((current) => current ? { ...current, path: event.target.value } : current)} /></label>
          </> : null}
        </div> : null}
        <div className="connector-env-section">
          <div className="connector-env-header"><strong>环境变量</strong><button type="button" onClick={addEnvField}>新增环境变量</button></div>
          {envFields.length === 0 ? <div className="connector-env-empty">未自动发现环境变量，可手动添加。</div> : null}
          {envFields.map((item, index) => <div className="connector-env-row" key={item.id}>
            <div className="connector-env-inputs">
              <input aria-label={`环境变量名称 ${index + 1}`} placeholder="变量名，例如 API_KEY" value={item.name} onChange={(event) => updateEnvField(index, { name: event.target.value })} />
              <input aria-label={`环境变量值 ${index + 1}`} type={item.secret ? "password" : "text"} placeholder={item.description ?? (item.required ? "必填" : "可选")} value={item.value} onChange={(event) => updateEnvField(index, { value: event.target.value })} />
            </div>
            <div className="connector-env-controls">
              <label><input type="checkbox" checked={item.required} onChange={(event) => updateEnvField(index, { required: event.target.checked })} /> 必填</label>
              <button type="button" onClick={() => updateEnvField(index, { secret: !item.secret })}>{item.secret ? "取消敏感" : `标记为敏感 ${index + 1}`}</button>
              <button type="button" aria-label={`删除环境变量 ${index + 1}`} onClick={() => removeEnvField(index)}>删除</button>
            </div>
          </div>)}
        </div>
        <div className="connector-import-step"><span>3</span><strong>确认保存</strong><span>导入后默认关闭</span></div>
        {missingRequiredEnv.length ? <div className="connector-import-required" role="status">请填写必填环境变量：{missingRequiredEnv.join("、")}</div> : null}
        <div className="connector-dialog-actions"><button type="button" onClick={onClose}>取消</button><button className="primary" type="button" disabled={!effectiveCandidate || !effectiveCandidate.command.trim() || !name.trim() || missingRequiredEnv.length > 0 || busy} onClick={() => void confirm()}>{busy ? "保存中…" : "保存并关闭"}</button></div>
      </>}
    </div>
  </div>;
}
