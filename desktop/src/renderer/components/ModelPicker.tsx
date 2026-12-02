import { useState } from "react";

import { useAppState } from "../store";
import { CaretDownIcon } from "./Icons";
import { ModelMenu } from "./ModelMenu";

export function ModelPicker() {
  const { models, activeModelId } = useAppState();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const activeModel = models.find((model) => model.id === activeModelId) ?? null;

  return (
    <>
      <button
        className="model-picker"
        id="model-picker"
        type="button"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        title="选择模型"
        onClick={(event) => {
          event.stopPropagation();
          if (anchor) {
            setAnchor(null);
            return;
          }
          setAnchor(event.currentTarget);
        }}
      >
        <span className="model-picker-dot" />
        <span className="model-picker-name">{activeModel?.name ?? "配置模型"}</span>
        <span className="model-picker-caret"><CaretDownIcon /></span>
      </button>
      {anchor ? <ModelMenu anchor={anchor} onClose={() => setAnchor(null)} /> : null}
    </>
  );
}
