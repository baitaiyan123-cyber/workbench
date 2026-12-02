import { useState, type DragEvent } from "react";
import { createPortal } from "react-dom";

import { useDesktopActions } from "../actions";
import type { SkillView } from "../types";

export function SkillImportDialog({ onClose }: { onClose: () => void }) {
  const actions = useDesktopActions();
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  const run = async (loader: () => Promise<SkillView | null>) => {
    if (busy) return;
    setBusy(true);
    try {
      const imported = await loader();
      if (imported) onClose();
    } finally {
      setBusy(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    const path = window.agentDesktop.getPathForFile(file);
    if (!path) return;
    void run(() => actions.importSkillPath(path));
  };

  return createPortal(
    <div className="skill-detail-backdrop" onClick={onClose}>
      <div
        className="skill-import-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="导入技能"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="skill-import-header">
          <h2>导入技能</h2>
          <button className="skill-detail-close" type="button" aria-label="关闭导入技能" onClick={onClose}>×</button>
        </header>
        <button
          className={`skill-dropzone${dragging ? " dragging" : ""}`}
          type="button"
          aria-label="选择技能文件夹"
          disabled={busy}
          onClick={() => { void run(() => actions.importCustomSkill()); }}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
        >
          <span className="skill-dropzone-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
              <path d="M12 16v-5" />
              <path d="M9.5 13.5 12 11l2.5 2.5" />
            </svg>
          </span>
          <span>{busy ? "正在导入…" : "拖拽文件夹或点击上传"}</span>
        </button>
        <div className="skill-import-requirements">
          <h3>文件要求</h3>
          <ul>
            <li>文件夹或者 .zip 需要包含 SKILL.md 文件</li>
            <li>.md 文件需包含 YAML 格式的技能名称和描述</li>
          </ul>
        </div>
        <button
          className="skill-import-zip"
          type="button"
          disabled={busy}
          onClick={() => { void run(() => actions.importZipSkill()); }}
        >
          选择 ZIP 文件
        </button>
      </div>
    </div>,
    document.body,
  );
}
