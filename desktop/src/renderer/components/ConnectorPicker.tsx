import { useEffect, useState } from "react";

import { useDesktopActions } from "../actions";
import { useUi } from "../overlay";
import { useAppState } from "../store";
import { CaretDownIcon } from "./Icons";
import { Popover } from "./Popover";

export function ConnectorPicker() {
  const { connectors, connectorIds } = useAppState();
  const { refreshConnectors, toggleConversationConnector } = useDesktopActions();
  const { openConnectorManager } = useUi();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const available = connectors.filter((connector) => connector.status === "running" && connector.id);
  const label = connectorIds.length > 0 ? `已选择 ${connectorIds.length} 个连接器` : "选择连接器";

  useEffect(() => { void refreshConnectors().catch(() => undefined); }, [refreshConnectors]);

  return <>
    <button className={`connector-picker${connectorIds.length > 0 ? " active" : ""}`} id="connector-picker" type="button" aria-haspopup="menu" aria-expanded={anchor !== null} aria-label={label} title="选择当前会话使用的连接器" onClick={(event) => { event.stopPropagation(); setAnchor(anchor ? null : event.currentTarget); }}>
      <span className="connector-picker-icon" aria-hidden="true">⬡</span><span className="connector-picker-name">{label}</span><span className="connector-picker-caret"><CaretDownIcon /></span>
    </button>
    {anchor ? <Popover anchor={anchor} width={280} placement="above-start" className="connector-menu" role="menu" onClose={() => setAnchor(null)}>
      {available.map((connector) => { const id = connector.id as string; const selected = connectorIds.includes(id); const sourceLabel = connector.source === "package" ? "代码包" : "mcp.json"; return <div className="connector-menu-row" key={id}>
        <div className="connector-menu-info"><span className="connector-menu-name">{connector.name}</span><span className="connector-menu-url">{sourceLabel} · {connector.remote?.url ?? `${connector.transport} · ${connector.toolCount ?? 0} 个工具`}</span></div>
        <button className={`connector-switch${selected ? " on" : ""}`} type="button" role="switch" aria-checked={selected} aria-label={`${connector.name} 会话使用开关`} onClick={() => { void toggleConversationConnector(id); }}><span className="connector-switch-knob" /></button>
      </div>; })}
      {available.length === 0 ? <div className="connector-menu-empty">暂无已开启的连接器</div> : null}
      <div className="connector-menu-divider" />
      <button className="connector-menu-manage" type="button" onClick={() => { setAnchor(null); openConnectorManager(); }}>管理连接器</button>
    </Popover> : null}
  </>;
}
