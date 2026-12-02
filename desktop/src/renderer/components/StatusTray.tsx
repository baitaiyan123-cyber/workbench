import { useAppState } from "../store";

export function StatusTray() {
  const { statusText, connection } = useAppState();

  return (
    <div className="status-tray">
      <span className="status-connection">
        <span className={`dot${connection === "已连接" ? " online" : ""}`} />
        {statusText}
      </span>
    </div>
  );
}
