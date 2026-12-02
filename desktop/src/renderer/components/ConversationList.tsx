import { useEffect, useRef, useState } from "react";

import { useDesktopActions } from "../actions";
import { useUi } from "../overlay";
import type { ConversationView } from "../state";
import { useAppState } from "../store";
import { ConfirmDialog } from "./ConfirmDialog";
import { RenameIcon, TrashIcon } from "./Icons";
import { Popover } from "./Popover";

type MenuState = { id: string; anchor: HTMLElement } | null;

function RenameInput({
  conversationId,
  initialTitle,
  isActive,
  onDone,
  onSave,
}: {
  conversationId: string;
  initialTitle: string;
  isActive: boolean;
  onDone: () => void;
  onSave: (conversationId: string, title: string) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const settledRef = useRef(false);
  const [title, setTitle] = useState(initialTitle);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const finish = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    const trimmed = title.trim();
    onDone();
    if (trimmed && trimmed !== initialTitle) onSave(conversationId, trimmed);
  };

  return (
    <div className={`conversation-row editing${isActive ? " active" : ""}`}>
      <input
        ref={ref}
        className="conversation-rename-input"
        data-rename-input-id={conversationId}
        value={title}
        maxLength={200}
        aria-label="重命名会话"
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            finish();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            settledRef.current = true;
            onDone();
          }
        }}
        onBlur={finish}
      />
    </div>
  );
}

export function ConversationList({ follow }: { follow: () => void }) {
  const { conversations, conversationId } = useAppState();
  const actions = useDesktopActions();
  const { closeSkillManager } = useUi();
  const [menu, setMenu] = useState<MenuState>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ConversationView | null>(null);

  const closeMenu = () => setMenu(null);

  const groups: Array<{ key: string; label: string; conversations: ConversationView[] }> = [];
  const groupIndex = new Map<string, number>();
  for (const conversation of conversations) {
    const key = conversation.workspaceId ?? "none";
    const existing = groupIndex.get(key);
    if (existing !== undefined) {
      groups[existing].conversations.push(conversation);
      continue;
    }
    groupIndex.set(key, groups.length);
    groups.push({
      key,
      label: conversation.workspaceName ?? (conversation.workspaceId ? "已绑定工作区" : "通用对话"),
      conversations: [conversation],
    });
  }

  const menuConversation = menu ? conversations.find((item) => item.id === menu.id) ?? null : null;

  const requestDeleteConversation = (conversation: ConversationView) => {
    closeMenu();
    setPendingDelete(conversation);
  };

  const confirmDeleteConversation = () => {
    const conversation = pendingDelete;
    if (!conversation) return;
    setPendingDelete(null);
    void actions.deleteConversation(conversation.id);
  };

  return (
    <div className="recent-conversations" onScroll={() => { if (menu) closeMenu(); }}>
      <div className="section-label">最近</div>
      {groups.length === 0 ? <div className="conversation-empty">还没有会话</div> : null}
      {groups.map((group) => (
        <section className="conversation-group" key={group.key}>
          <div className="group-label">{group.label}</div>
          {group.conversations.map((conversation) => {
            const isActive = conversationId === conversation.id;
            if (editingId === conversation.id) {
              return (
                <RenameInput
                  key={conversation.id}
                  conversationId={conversation.id}
                  initialTitle={conversation.title || ""}
                  isActive={isActive}
                  onDone={() => setEditingId(null)}
                  onSave={(id, title) => void actions.renameConversation(id, title)}
                />
              );
            }
            const isMenuOpen = menu?.id === conversation.id;
            return (
              <div
                className={`conversation-row${isActive ? " active" : ""}${isMenuOpen ? " menu-open" : ""}`}
                key={conversation.id}
              >
                <button
                  className={`conversation-item${isActive ? " active" : ""}`}
                  data-conversation-id={conversation.id}
                  onClick={() => {
                    follow();
                    closeSkillManager();
                    void actions.openConversation(conversation.id);
                  }}
                >
                  <span>{conversation.title || "未命名会话"}</span>
                </button>
                <button
                  className="conversation-more"
                  type="button"
                  data-open-conversation-menu={conversation.id}
                  aria-label="会话操作"
                  aria-haspopup="menu"
                  aria-expanded={isMenuOpen}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (isMenuOpen) {
                      closeMenu();
                      return;
                    }
                    setMenu({ id: conversation.id, anchor: event.currentTarget });
                  }}
                >
                  ⋯
                </button>
              </div>
            );
          })}
        </section>
      ))}
      {menu && menuConversation ? (
        <Popover
          anchor={menu.anchor}
          width={176}
          height={96}
          placement="below-end"
          className="conversation-menu"
          role="menu"
          onClose={closeMenu}
        >
          <button
            className="conversation-menu-item"
            type="button"
            role="menuitem"
            data-rename-conversation-id={menuConversation.id}
            onClick={() => {
              closeMenu();
              setEditingId(menuConversation.id);
            }}
          >
            <RenameIcon />
            <span>重命名</span>
          </button>
          <button
            className="conversation-menu-item delete"
            type="button"
            role="menuitem"
            data-delete-conversation-id={menuConversation.id}
            onClick={() => requestDeleteConversation(menuConversation)}
          >
            <TrashIcon />
            <span>删除</span>
          </button>
        </Popover>
      ) : null}
      {pendingDelete ? (
        <ConfirmDialog
          title="删除会话"
          description={`确定删除会话“${pendingDelete.title || "未命名会话"}”吗？删除后聊天记录将无法恢复。`}
          confirmLabel="确认删除"
          danger
          onConfirm={confirmDeleteConversation}
          onCancel={() => setPendingDelete(null)}
        />
      ) : null}
    </div>
  );
}
