import { useDesktopActions } from "../actions";
import { useUi } from "../overlay";
import { AccountPanel } from "./AccountPanel";
import { ConversationList } from "./ConversationList";
import { SidebarCollapseIcon } from "./Icons";

const logoUrl = new URL("../assets/workbench-logo-mark.png", import.meta.url).href;

export function Sidebar({ follow, onToggle }: { follow: () => void; onToggle: () => void }) {
  const actions = useDesktopActions();
  const { openSkillManager, closeSkillManager, openConnectorManager, closeConnectorManager } = useUi();

  const startNewConversation = () => {
    follow();
    closeSkillManager();
    closeConnectorManager();
    void actions.newConversation();
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-toolbar">
        <div className="sidebar-tools">
          <button
            className="sidebar-toggle"
            type="button"
            title="收起侧边栏"
            aria-label="收起侧边栏"
            aria-expanded="true"
            onClick={onToggle}
          >
            <SidebarCollapseIcon />
          </button>
        </div>
      </div>
      <div className="brand sidebar-brand">
        <img className="brand-logo" src={logoUrl} alt="Workbench logo" />
        <strong className="brand-wordmark">WorkBench</strong>
      </div>
      <button className="new-conversation" id="new-conversation" type="button" onClick={startNewConversation}>
        <span className="new-conversation-icon">＋</span>
        <span>新建会话</span>
      </button>
      <button className="skill-manager-entry" type="button" onClick={openSkillManager}>
        <span className="skill-manager-entry-icon" aria-hidden="true">✦</span>
        <span>技能管理</span>
      </button>
      <button
        className="connector-manager-entry"
        id="connector-manager-entry"
        type="button"
        onClick={() => {
          void actions.refreshConnectors().catch(() => undefined);
          openConnectorManager();
        }}
      >
        <span className="connector-manager-entry-icon" aria-hidden="true">⚙</span>
        <span>连接器管理</span>
      </button>
      <ConversationList follow={follow} />
      <AccountPanel />
    </aside>
  );
}
