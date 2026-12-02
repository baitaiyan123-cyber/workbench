import { useDesktopActions } from "../actions";
import { useUi } from "../overlay";
import { useAppState } from "../store";
import { CheckIcon, RenameIcon, TrashIcon } from "./Icons";
import { Popover } from "./Popover";

export function ModelMenu({ anchor, onClose }: { anchor: HTMLElement; onClose: () => void }) {
  const { models, activeModelId } = useAppState();
  const actions = useDesktopActions();
  const { openModelDialog } = useUi();

  return (
    <Popover anchor={anchor} width={248} placement="above-start" className="model-menu" role="menu" onClose={onClose}>
      {models.map((model) => {
        const isActive = model.id === activeModelId;
        return (
          <div className={`model-menu-item${isActive ? " selected" : ""}`} key={model.id}>
            <button
              className="model-menu-item-main"
              type="button"
              role="menuitem"
              data-activate-model={model.id}
              onClick={async () => {
                if (await actions.activateModel(model.id)) onClose();
              }}
            >
              <span className="model-menu-item-text">
                <span className="model-menu-item-name">{model.name}</span>
                <span className="model-menu-item-sub">{model.model}</span>
              </span>
            </button>
            <button
              className="model-menu-edit"
              type="button"
              data-edit-model={model.id}
              aria-label="编辑模型"
              title="编辑模型"
              onClick={() => {
                onClose();
                openModelDialog(model.id);
              }}
            >
              <RenameIcon />
            </button>
            <button
              className="model-menu-delete"
              type="button"
              data-delete-model={model.id}
              aria-label="删除模型"
              title={isActive ? "正在使用，无法删除" : "删除模型"}
              disabled={isActive}
              onClick={async () => {
                if (!window.confirm(`确定删除模型“${model.name}”吗？`)) return;
                if (await actions.deleteModel(model.id, model.name)) onClose();
              }}
            >
              <TrashIcon />
            </button>
            {isActive ? <CheckIcon /> : null}
          </div>
        );
      })}
      {models.length > 0 ? <div className="model-menu-divider" /> : null}
      <button
        className="model-menu-item configure"
        type="button"
        role="menuitem"
        data-open-model-dialog
        onClick={() => {
          onClose();
          openModelDialog(null);
        }}
      >
        <span className="model-menu-item-name">＋ 配置自定义模型</span>
      </button>
    </Popover>
  );
}
