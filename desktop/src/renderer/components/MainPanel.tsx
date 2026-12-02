import type { AutoScroll } from "../hooks/useAutoScroll";
import { useAppState } from "../store";
import { ChatPanel } from "./ChatPanel";
import { Composer } from "./Composer";
import { StatusTray } from "./StatusTray";

export function MainPanel({ autoScroll }: { autoScroll: AutoScroll }) {
  const { conversationId, conversations } = useAppState();
  const active = conversationId
    ? conversations.find((conversation) => conversation.id === conversationId)
    : undefined;
  const title = active?.title?.trim() || "未命名会话";

  return (
    <main className="main-panel">
      {conversationId ? (
        <div className="main-topbar">
          <h1 className="main-topbar-title" title={title}>{title}</h1>
          <StatusTray />
        </div>
      ) : (
        <>
          <div className="main-drag-strip" aria-hidden="true" />
          <div className="main-status-float">
            <StatusTray />
          </div>
        </>
      )}
      <ChatPanel autoScroll={autoScroll} />
      <Composer follow={autoScroll.follow} pause={autoScroll.pause} />
    </main>
  );
}
