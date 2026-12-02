import { useEffect, useState } from "react";
import { useDesktopActions } from "../actions";

export function ConnectorLogDialog({ connectorId, name, error, onClose }: { connectorId: string; name: string; error?: string; onClose: () => void }) {
  const { loadConnectorLogs } = useDesktopActions();
  const [logs, setLogs] = useState<string[]>([]);
  useEffect(() => { void loadConnectorLogs(connectorId).then(setLogs); }, [connectorId]);
  return <div className="connector-dialog-backdrop" onClick={onClose}><div className="connector-log-dialog" role="dialog" aria-modal="true" aria-label={`${name} 日志`} onClick={(event) => event.stopPropagation()}><header className="connector-dialog-header"><h2>{name} 日志</h2><button type="button" aria-label="关闭" onClick={onClose}>×</button></header>{error ? <p className="connector-log-error">启动错误：{error}</p> : null}<pre className="connector-log">{logs.length ? logs.join("\n") : "暂无进程日志"}</pre></div></div>;
}
