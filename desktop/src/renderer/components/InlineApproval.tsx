import { useAppState } from "../store";
import { useDesktopActions } from "../actions";

export function InlineApproval() {
  const { pendingApproval } = useAppState();
  const actions = useDesktopActions();

  if (!pendingApproval) return null;

  if (pendingApproval.operation === "workspace.exec") {
    return (
      <div className="inline-approval command-approval">
        <div className="approval-title">需要确认执行命令</div>
        <pre className="approval-command">{pendingApproval.command || "（未提供命令）"}</pre>
        <div className="approval-actions">
          <button id="reject" className="secondary" type="button" onClick={() => void actions.rejectChange()}>
            拒绝
          </button>
          <button id="approve" className="danger" type="button" onClick={() => void actions.approveChange()}>
            运行
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="inline-approval">
      <div className="approval-title">需要确认本地修改</div>
      <div className="approval-path">{pendingApproval.path}</div>
      <pre>{pendingApproval.patch || "将创建新的本地资源"}</pre>
      <div className="approval-actions">
        <button id="reject" className="secondary" type="button" onClick={() => void actions.rejectChange()}>
          拒绝
        </button>
        <button id="approve" className="danger" type="button" onClick={() => void actions.approveChange()}>
          确认应用
        </button>
      </div>
    </div>
  );
}
