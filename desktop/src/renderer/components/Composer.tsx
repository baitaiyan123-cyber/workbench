import { useEffect, useState, type FormEvent, type KeyboardEvent } from "react";

import { useDesktopActions } from "../actions";
import { getChatLockMessage } from "../state";
import { useAppState } from "../store";
import { useDispatch } from "../store";
import { ConnectorPicker } from "./ConnectorPicker";
import { ContextUsage } from "./ContextUsage";
import { ModelPicker } from "./ModelPicker";
import { PermissionPicker } from "./PermissionPicker";
import { SkillPicker } from "./SkillPicker";

export function Composer({ follow, pause }: { follow: () => void; pause: () => void }) {
  const state = useAppState();
  const dispatch = useDispatch();
  const actions = useDesktopActions();
  const [prompt, setPrompt] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const lockMessage = getChatLockMessage(state.authenticated);
  const isFreshConversation = state.conversationId === null && state.messages.length === 0;
  const folderLabel = state.workspace?.displayName ?? "选择本地文件夹";

  useEffect(() => {
    if (!state.processing) setCancelling(false);
  }, [state.processing]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (state.processing) return;
    follow();
    void actions.send(prompt, {
      onAccepted: () => setPrompt(""),
      onFailure: pause,
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  };

  return (
    <form className={`composer${isFreshConversation ? " composer-centered" : ""}`} id="composer" onSubmit={submit}>
      <textarea
        id="prompt"
        placeholder={lockMessage ?? "今天想做些什么？"}
        rows={3}
        disabled={!state.authenticated}
        value={prompt}
        onChange={(event) => setPrompt(event.target.value)}
        onKeyDown={handleKeyDown}
      />
      <div className="composer-actions">
        <div className="composer-context">
          <div className="execution-mode" role="group" aria-label="执行模式">
            <button
              className={state.executionMode === "auto" ? "active" : ""}
              type="button"
              aria-pressed={state.executionMode === "auto"}
              onClick={() => dispatch({ type: "execution.mode", mode: "auto" })}
            >
              自动协作
            </button>
            <button
              className={state.executionMode === "single" ? "active" : ""}
              type="button"
              aria-pressed={state.executionMode === "single"}
              onClick={() => dispatch({ type: "execution.mode", mode: "single" })}
            >
              普通模式
            </button>
          </div>
          {state.workspaceLocked ? (
            <span className="workspace-locked">
              {state.workspaceUnavailable
                ? "本地文件夹不可用"
                : state.workspace
                  ? `已固定：${folderLabel}`
                  : "当前会话未选择文件夹"}
            </span>
          ) : (
            <button className="workspace-picker" id="workspace-picker" type="button" onClick={() => void actions.chooseWorkspace()}>
              <span className="folder-icon">＋</span>
              <span>{folderLabel}</span>
            </button>
          )}
          <SkillPicker />
          <ConnectorPicker />
        </div>
        <div className="composer-submit">
          <ContextUsage />
          <PermissionPicker />
          <ModelPicker />
          {state.processing ? (
            <button
              className="send stop"
              type="button"
              aria-label="停止生成"
              title="停止生成"
              disabled={cancelling || !state.runId}
              onClick={() => {
                setCancelling(true);
                void actions.cancelRun();
              }}
            >
              <span className="stop-icon" aria-hidden="true" />
            </button>
          ) : (
            <button className="send" type="submit" aria-label="发送消息" disabled={!state.authenticated}>↑</button>
          )}
        </div>
      </div>
    </form>
  );
}
