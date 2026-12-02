import { useState } from "react";
import { createPortal } from "react-dom";

import { useApplyPermissionMode } from "../hooks/usePermissionMode";
import { AlertIcon, FolderIcon, GlobeIcon, TerminalIcon } from "./Icons";

export function PermissionConfirmDialog({ onClose }: { onClose: () => void }) {
  const [acknowledged, setAcknowledged] = useState(false);
  const applyPermissionMode = useApplyPermissionMode();

  const confirm = async () => {
    if (!acknowledged) return;
    if (await applyPermissionMode("full")) onClose();
  };

  return createPortal(
    <div className="permission-confirm-backdrop">
      <div className="permission-confirm" role="dialog" aria-modal="true" aria-label="确认允许完全访问">
        <div className="permission-confirm-header">
          <span className="permission-confirm-alert"><AlertIcon /></span>
          <h2>确认允许完全访问?</h2>
          <button className="permission-confirm-close" type="button" data-close-permission-confirm aria-label="关闭" onClick={onClose}>×</button>
        </div>
        <div className="permission-confirm-body">
          <p>开启完全访问后，所有任务将减少确认步骤并直接操作您的电脑，请谨慎操作。包括以下内容：</p>
          <div className="permission-risk-list">
            <div className="permission-risk">
              <span className="permission-risk-icon"><FolderIcon /></span>
              <div><strong>文件操作</strong><span>读取、创建、修改、上传或删除此计算机上任意位置的文件</span></div>
            </div>
            <div className="permission-risk">
              <span className="permission-risk-icon"><TerminalIcon /></span>
              <div><strong>终端命令</strong><span>运行命令、安装软件和更改系统设置</span></div>
            </div>
            <div className="permission-risk">
              <span className="permission-risk-icon"><GlobeIcon /></span>
              <div><strong>访问互联网</strong><span>访问网站、发送数据并使用已启用的连接器</span></div>
            </div>
          </div>
          <label className="permission-ack">
            <input
              type="checkbox"
              id="permission-ack"
              checked={acknowledged}
              onChange={(event) => setAcknowledged(event.target.checked)}
            />
            <span>我已了解风险，并对自己的数据安全负责</span>
          </label>
        </div>
        <div className="permission-confirm-footer">
          <button className="secondary" type="button" data-close-permission-confirm onClick={onClose}>取消</button>
          <button
            className="permission-danger"
            type="button"
            data-confirm-full-access
            disabled={!acknowledged}
            onClick={() => void confirm()}
          >
            允许完全访问
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
