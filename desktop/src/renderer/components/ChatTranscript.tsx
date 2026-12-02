const logoUrl = new URL("../assets/workbench-logo-mark.png", import.meta.url).href;

import type { ChatMessage } from "../state";
import { useAppState } from "../store";
import { InlineApproval } from "./InlineApproval";
import { CollaborationTrace } from "./CollaborationTrace";
import { MessageRenderer } from "./MessageRenderer";
import { ProgressTrace } from "./ProgressTrace";

function AssistantAvatar() {
  return (
    <div className="avatar assistant-avatar">
      <img src={logoUrl} alt="WorkBench assistant logo" />
    </div>
  );
}

function Message({ message }: { message: ChatMessage }) {
  const avatar = message.role === "user" ? "我" : "·";
  const roleLabel = message.role === "user" ? "你" : message.role === "assistant" ? "WorkBench" : "系统";
  return (
    <article className={`message ${message.role}`}>
      {message.role === "assistant" ? <AssistantAvatar /> : <div className="avatar">{avatar}</div>}
      <div className="message-body">
        <div className="message-role">{roleLabel}</div>
        {message.progress?.length ? (
          <ProgressTrace
            progress={message.progress}
            reasoning={message.reasoning ?? {}}
            processing={false}
            {...(typeof message.durationMs === "number" ? { durationMs: message.durationMs } : {})}
          />
        ) : null}
        {message.role === "assistant" ? (
          <CollaborationTrace collaboration={message.collaboration ?? null} runId={message.runId} />
        ) : null}
        <MessageRenderer parts={message.parts} />
      </div>
    </article>
  );
}

export function ChatTranscript() {
  const { messages, progress, reasoning, processing, collaboration, runId } = useAppState();
  const hasAgentActivity = processing || progress.length > 0;
  const lastMessage = messages[messages.length - 1];
  const currentAssistant = hasAgentActivity && lastMessage?.role === "assistant" ? lastMessage : null;
  const visibleMessages = currentAssistant ? messages.slice(0, -1) : messages;

  if (messages.length === 0 && !hasAgentActivity) {
    return (
      <div className="empty-state">
        <div className="empty-icon">✦</div>
        <h2>准备好开始聊天</h2>
        <p>可以直接提问，也可以在发送前选择一个本地文件夹。</p>
      </div>
    );
  }

  return (
    <>
      {visibleMessages.map((message, index) => (
        <Message key={`${index}-${message.role}`} message={message} />
      ))}
      {hasAgentActivity ? (
        <article className="message assistant agent-response" role="status" aria-live="polite">
          <AssistantAvatar />
          <div className="message-body">
            <div className="message-role">WorkBench</div>
            <ProgressTrace progress={progress} reasoning={reasoning} processing={processing} />
            <CollaborationTrace collaboration={collaboration} runId={runId} />
            {currentAssistant ? <MessageRenderer parts={currentAssistant.parts} /> : null}
          </div>
        </article>
      ) : null}
      <InlineApproval />
    </>
  );
}
