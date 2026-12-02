import { useState } from "react";

import { useAppState } from "../../store";
import type { MessagePart } from "../../types";

type FileProps = Extract<MessagePart, { type: "file" }>;

export function FilePart({ part }: { part: FileProps }) {
  const { workspace, conversationWorkspaceId } = useAppState();
  const [failed, setFailed] = useState(false);

  const download = async () => {
    try {
      const workspaceId = workspace?.workspaceId ?? conversationWorkspaceId;
      const buffer = await window.agentDesktop.artifactDownload(workspaceId, part.artifactId);
      const url = URL.createObjectURL(new Blob([buffer]));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = part.name;
      anchor.click();
      URL.revokeObjectURL(url);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  };

  return (
    <div className="part-file-card">
      <span className="part-file-icon" aria-hidden="true" />
      <span className="part-file-name">{part.name}</span>
      {typeof part.size === "number" ? (
        <span className="part-file-size">{part.size}</span>
      ) : null}
      <button type="button" className="part-file-download" onClick={download}>
        下载
      </button>
      {failed ? <div className="part-file-error">下载失败</div> : null}
    </div>
  );
}
