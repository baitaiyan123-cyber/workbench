import { useRef, useState } from "react";

import { useDesktopActions } from "../actions";
import { validateAuthInput } from "../state";
import { useAppState, useNotify } from "../store";
import { GearIcon, LogoutIcon } from "./Icons";
import { Popover } from "./Popover";

function accountName(email: string | null): string {
  if (!email) return "我的账户";
  return email.split("@")[0] || email;
}

export function AccountPanel() {
  const { authenticated, accountEmail } = useAppState();
  const actions = useDesktopActions();
  const notify = useNotify();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [confirmingLogout, setConfirmingLogout] = useState(false);
  const [failedAvatar, setFailedAvatar] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  if (authenticated) {
    const name = accountName(accountEmail);
    const avatarUrl = accountEmail && failedAvatar !== accountEmail
      ? `https://api.dicebear.com/9.x/notionists/svg?seed=${encodeURIComponent(accountEmail)}&backgroundColor=e8ecf1`
      : null;
    return (
      <div className="account-bar">
        <button
          className="account-trigger"
          type="button"
          aria-haspopup="menu"
          aria-expanded={menuAnchor !== null}
          aria-label="账户菜单"
          title={accountEmail ?? undefined}
          onClick={(event) => setMenuAnchor(menuAnchor ? null : event.currentTarget)}
        >
          <span className="account-avatar">
            {avatarUrl
              ? <img src={avatarUrl} alt="" onError={() => setFailedAvatar(accountEmail ?? "")} />
              : name.slice(0, 1).toUpperCase()}
          </span>
          <span className="account-name">{name}</span>
        </button>
        {menuAnchor ? (
          <Popover
            anchor={menuAnchor}
            width={180}
            height={92}
            placement="above-start"
            className="account-menu"
            role="menu"
            onClose={() => setMenuAnchor(null)}
          >
            <button
              className="account-menu-item"
              type="button"
              role="menuitem"
              data-account-settings
              onClick={() => {
                setMenuAnchor(null);
                notify("warning", "设置", "功能正在设计中");
              }}
            >
              <GearIcon />
              <span>设置</span>
            </button>
            <button
              className="account-menu-item"
              type="button"
              role="menuitem"
              data-account-logout
              onClick={() => {
                setMenuAnchor(null);
                setConfirmingLogout(true);
              }}
            >
              <LogoutIcon />
              <span>退出登录</span>
            </button>
          </Popover>
        ) : null}
        {confirmingLogout ? (
          <div className="logout-confirm-backdrop">
            <div className="logout-confirm" role="dialog" aria-modal="true" aria-label="确认退出登录">
              <div className="logout-confirm-header">
                <h2>确认退出登录?</h2>
                <button
                  className="logout-confirm-close"
                  type="button"
                  data-close-logout
                  aria-label="关闭"
                  onClick={() => setConfirmingLogout(false)}
                >
                  ×
                </button>
              </div>
              <p>退出登录会停止所有执行中的任务，请谨慎操作。</p>
              <div className="logout-confirm-footer">
                <button className="secondary" type="button" data-close-logout onClick={() => setConfirmingLogout(false)}>取消</button>
                <button
                  className="logout-danger"
                  type="button"
                  data-confirm-logout
                  onClick={() => {
                    setConfirmingLogout(false);
                    void actions.logout();
                  }}
                >
                  退出登录
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  const submit = (path: "login" | "register") => {
    const validationMessage = validateAuthInput(email, password);
    if (validationMessage) {
      notify("warning", "信息不完整", validationMessage);
      (validationMessage.includes("邮箱") ? emailRef : passwordRef).current?.focus();
      return;
    }
    void (path === "login" ? actions.login(email, password) : actions.register(email, password));
  };

  return (
    <div className="account-bar">
      <div className="account-login">
        <div className="account-login-title">登录后同步会话</div>
        <div className="account-fields">
          <input
            id="email"
            ref={emailRef}
            type="email"
            placeholder="邮箱"
            aria-label="邮箱"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <input
            id="password"
            ref={passwordRef}
            type="password"
            placeholder="密码"
            aria-label="密码"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </div>
        <div className="account-actions">
          <button id="login" className="secondary" type="button" onClick={() => submit("login")}>登录</button>
          <button id="register" className="secondary" type="button" onClick={() => submit("register")}>注册</button>
        </div>
      </div>
    </div>
  );
}
