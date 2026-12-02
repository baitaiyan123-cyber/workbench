import { useState } from "react";

import type { ConnectorHeaderInput } from "../types";
import { Select } from "./Select";

type EditableHeader = ConnectorHeaderInput & { id: string };
type RemoteConnectorInput = { name: string; url: string; transport: "streamable-http" | "sse"; path?: string; token?: string; headers?: ConnectorHeaderInput[] };

function createHeader(): EditableHeader {
  return { id: crypto.randomUUID(), name: "", value: "", secret: false };
}

export function RemoteConnectorDialog({ initial, onClose, onSave }: { initial?: Partial<RemoteConnectorInput>; onClose: () => void; onSave: (input: RemoteConnectorInput) => Promise<boolean> }) {
  const [name, setName] = useState(initial?.name ?? "");
  const [url, setUrl] = useState(initial?.url ?? "");
  const [transport, setTransport] = useState<RemoteConnectorInput["transport"]>(initial?.transport ?? "streamable-http");
  const [path, setPath] = useState(initial?.path ?? "");
  const [token, setToken] = useState("");
  const [headers, setHeaders] = useState<EditableHeader[]>(initial?.headers?.map((item) => ({ ...item, id: crypto.randomUUID() })) ?? []);
  const [busy, setBusy] = useState(false);

  const updateHeader = (id: string, patch: Partial<EditableHeader>) => setHeaders((current) => current.map((item) => item.id === id ? { ...item, ...patch } : item));
  const removeHeader = (id: string) => setHeaders((current) => current.filter((item) => item.id !== id));

  const save = async () => {
    if (!name.trim() || !url.trim() || busy) return;
    setBusy(true);
    const customHeaders = headers
      .map(({ id: _id, name: headerName, value, secret }) => ({ name: headerName.trim(), value, ...(secret ? { secret: true } : {}) }))
      .filter((item) => item.name || item.value);
    const ok = await onSave({
      name: name.trim(),
      url: url.trim(),
      transport,
      ...(path.trim() ? { path: path.trim() } : {}),
      ...(token ? { token } : {}),
      ...(customHeaders.length ? { headers: customHeaders } : {}),
    });
    setBusy(false);
    if (ok) onClose();
  };

  return <div className="connector-dialog-backdrop" onClick={onClose}>
    <div className="connector-config-dialog" role="dialog" aria-modal="true" aria-label="配置远程连接器" onClick={(event) => event.stopPropagation()}>
      <header className="connector-dialog-header"><h2>{initial ? "编辑远程连接器" : "配置远程连接器"}</h2><button type="button" aria-label="关闭" onClick={onClose}>×</button></header>
      <div className="connector-dialog-note">远程 MCP 需要填写服务地址。认证信息会保存在本机安全存储中。</div>
      <label className="connector-field"><span>名称</span><input aria-label="名称" value={name} onChange={(event) => setName(event.target.value)} /></label>
      <label className="connector-field"><span>地址</span><input aria-label="地址" type="url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://example.com/mcp" /></label>
      <label className="connector-field"><span>传输协议</span><Select ariaLabel="传输协议" value={transport} options={[{ value: "streamable-http", label: "Streamable HTTP" }, { value: "sse", label: "SSE" }]} onChange={(value) => setTransport(value as RemoteConnectorInput["transport"])} /></label>
      <label className="connector-field"><span>MCP 路径 <em>可选</em></span><input aria-label="MCP 路径" value={path} onChange={(event) => setPath(event.target.value)} placeholder="默认使用地址中的路径" /></label>
      <label className="connector-field"><span>Bearer Token <em>可选</em></span><input aria-label="Bearer Token" type="password" value={token} onChange={(event) => setToken(event.target.value)} placeholder={initial ? "留空保留原 Token" : "输入服务要求的 Token"} /></label>
      <section className="connector-header-section" aria-label="自定义请求头">
        <div className="connector-env-header"><div><strong>自定义请求头</strong><span className="connector-section-hint">适用于组织标识、API Key 等认证字段</span></div><button type="button" onClick={() => setHeaders((current) => [...current, createHeader()])}>新增请求头</button></div>
        {headers.length === 0 ? <div className="connector-env-empty">没有自定义请求头时可留空。</div> : null}
        {headers.map((item, index) => <div className="connector-header-row" key={item.id}>
          <div className="connector-header-inputs">
            <input aria-label={`请求头名称 ${index + 1}`} placeholder="名称，例如 X-Organization" value={item.name} onChange={(event) => updateHeader(item.id, { name: event.target.value })} />
            <input aria-label={`请求头值 ${index + 1}`} type={item.secret ? "password" : "text"} placeholder="请求头值" value={item.value} onChange={(event) => updateHeader(item.id, { value: event.target.value })} />
          </div>
          <div className="connector-env-controls">
            <label><input type="checkbox" checked={Boolean(item.secret)} onChange={(event) => updateHeader(item.id, { secret: event.target.checked })} /> 敏感值</label>
            <button type="button" onClick={() => removeHeader(item.id)}>删除</button>
          </div>
        </div>)}
      </section>
      <div className="connector-dialog-actions"><button type="button" onClick={onClose}>取消</button><button className="primary" type="button" disabled={!name.trim() || !url.trim() || busy} onClick={() => void save()}>{busy ? "保存中…" : "保存"}</button></div>
    </div>
  </div>;
}
