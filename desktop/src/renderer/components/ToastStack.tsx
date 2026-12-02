import { useCallback, useEffect } from "react";

import { useAppState, useDispatch } from "../store";
import type { Notice } from "../state";

function Toast({ notice, onDismiss }: { notice: Notice; onDismiss: (id: string) => void }) {
  useEffect(() => {
    const timer = setTimeout(() => onDismiss(notice.id), 5000);
    return () => clearTimeout(timer);
  }, [notice.id, onDismiss]);

  return (
    <div className={`toast ${notice.kind}`} role="alert">
      <div className="toast-icon">{notice.kind === "success" ? "✓" : "!"}</div>
      <div className="toast-copy">
        <strong>{notice.title}</strong>
        <span>{notice.message}</span>
      </div>
      <button
        className="toast-close"
        type="button"
        data-dismiss-notice={notice.id}
        title="关闭通知"
        aria-label="关闭通知"
        onClick={() => onDismiss(notice.id)}
      >
        ×
      </button>
    </div>
  );
}

export function ToastStack() {
  const { notices } = useAppState();
  const dispatch = useDispatch();

  const dismiss = useCallback((noticeId: string) => {
    dispatch({ type: "ui.notice.remove", noticeId });
  }, [dispatch]);

  return (
    <div className="toast-stack" aria-live="polite">
      {notices.map((notice) => (
        <Toast key={notice.id} notice={notice} onDismiss={dismiss} />
      ))}
    </div>
  );
}
