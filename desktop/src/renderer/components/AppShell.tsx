import { useState } from "react";

import { useAutoScroll } from "../hooks/useAutoScroll";
import { useFullscreen } from "../hooks/useFullscreen";
import { useUi } from "../overlay";
import { useAppState } from "../store";
import { SidebarExpandIcon } from "./Icons";
import { MainPanel } from "./MainPanel";
import { Sidebar } from "./Sidebar";
import { SkillManager } from "./SkillManager";
import { ConnectorManager } from "./ConnectorManager";
import { ToastStack } from "./ToastStack";

export function AppShell() {
  const { conversationId, messages, progress, processing, pendingApproval } = useAppState();
  const { view } = useUi();
  const fullscreen = useFullscreen();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const autoScroll = useAutoScroll(conversationId, [messages, progress, processing, pendingApproval]);

  const toggleSidebar = () => setSidebarCollapsed((value) => !value);

  return (
    <div className="shell">
      <ToastStack />
      <div className={`layout${sidebarCollapsed ? " sidebar-collapsed" : ""}${fullscreen ? " is-fullscreen" : ""}`}>
        {sidebarCollapsed ? null : <Sidebar follow={autoScroll.follow} onToggle={toggleSidebar} />}
        {view === "skills" ? <SkillManager /> : view === "connectors" ? <ConnectorManager /> : <MainPanel autoScroll={autoScroll} />}
        {sidebarCollapsed ? (
          <button
            className="sidebar-reopen"
            type="button"
            title="展开侧边栏"
            aria-label="展开侧边栏"
            onClick={toggleSidebar}
          >
            <SidebarExpandIcon />
          </button>
        ) : null}
      </div>
    </div>
  );
}
