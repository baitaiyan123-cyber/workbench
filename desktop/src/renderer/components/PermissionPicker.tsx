import { useState } from "react";

import { useUi } from "../overlay";
import { CaretUpIcon, ShieldIcon } from "./Icons";
import { PermissionConfirmDialog } from "./PermissionConfirmDialog";
import { PermissionMenu } from "./PermissionMenu";

export function PermissionPicker() {
  const { permissionMode } = useUi();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const isFull = permissionMode === "full";

  return (
    <>
      <button
        className={`permission-picker${isFull ? " full" : ""}`}
        id="permission-picker"
        type="button"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        title="权限设置"
        onClick={(event) => {
          event.stopPropagation();
          if (anchor) {
            setAnchor(null);
            return;
          }
          setAnchor(event.currentTarget);
        }}
      >
        <span className="permission-picker-icon"><ShieldIcon /></span>
        <span className="permission-picker-name">{isFull ? "完全访问" : "默认权限"}</span>
        <span className="permission-picker-caret"><CaretUpIcon /></span>
      </button>
      {anchor ? (
        <PermissionMenu
          anchor={anchor}
          onClose={() => setAnchor(null)}
          onRequestConfirm={() => {
            setAnchor(null);
            setConfirmOpen(true);
          }}
        />
      ) : null}
      {confirmOpen ? <PermissionConfirmDialog onClose={() => setConfirmOpen(false)} /> : null}
    </>
  );
}
