import { useEffect, useRef } from "react";

import { getFetchedModelOptions, findProviderOption, resolveProviderOptions } from "../model-catalog";
import { useModelCatalog } from "../hooks/useModelCatalog";
import { getContextWindowOptions, useModelForm } from "../hooks/useModelForm";
import { useUi } from "../overlay";
import { useAppState, useDispatch, useNotify } from "../store";
import type { ModelList } from "../types";
import { Select } from "./Select";

function ModelDialogBody({ editingId, onClose }: { editingId: string | null; onClose: () => void }) {
  const { models } = useAppState();
  const dispatch = useDispatch();
  const notify = useNotify();
  const { catalog } = useModelCatalog();
  const providers = resolveProviderOptions(catalog.providers);
  const baseUrlRef = useRef<HTMLInputElement>(null);

  const form = useModelForm({ editingId, models, providers, onSaved, onClose });

  useEffect(() => {
    baseUrlRef.current?.focus();
  }, []);

  function onSaved(list: ModelList, wasEditing: boolean) {
    dispatch({ type: "models.loaded", ...list });
    notify("success", wasEditing ? "模型已更新" : "模型已保存", wasEditing ? "已更新模型配置" : "已切换为当前使用的模型");
  }

  const selectedProvider = findProviderOption(providers, form.values.provider)
    ?? findProviderOption(providers, "custom")
    ?? providers[0]
    ?? null;
  const selectedProviderId = selectedProvider?.id ?? form.values.provider;
  const modelChoices = getFetchedModelOptions(form.fetchedModels, form.values.model);
  const contextWindowOptions = getContextWindowOptions(form.values.contextWindowTokens);

  return (
    <div className="model-dialog-backdrop">
      <div className="model-dialog" role="dialog" aria-modal="true" aria-label={editingId ? "编辑模型" : "配置自定义模型"}>
        <div className="model-dialog-header">
          <h2>{editingId ? "编辑模型" : "配置自定义模型"}</h2>
          <button className="model-dialog-close" type="button" data-close-model-dialog aria-label="关闭" onClick={onClose}>×</button>
        </div>
        <div className="model-dialog-body">
          <label className="model-field">
            <span>供应商</span>
            <Select
              id="model-provider"
              ariaLabel="供应商"
              value={selectedProviderId}
              options={providers.map((provider) => ({ value: provider.id, label: provider.label }))}
              onChange={form.changeProvider}
            />
          </label>
          {catalog.error ? <div className="model-catalog-hint">{catalog.error}</div> : null}
          <label className="model-field">
            <span>接口地址</span>
            <input
              id="model-base-url"
              ref={baseUrlRef}
              type="url"
              placeholder="https://api.openai.com/v1"
              value={form.values.baseUrl}
              onChange={(event) => form.setField("baseUrl", event.target.value)}
              onBlur={() => void form.fetchModels("auto")}
            />
          </label>
          <label className="model-field">
            <span>API Key</span>
            <input
              id="model-api-key"
              type="password"
              placeholder={editingId ? "已保存，留空则保持不变" : "sk-..."}
              value={form.values.apiKey}
              autoComplete="off"
              onChange={(event) => form.setField("apiKey", event.target.value)}
              onBlur={() => void form.fetchModels("auto")}
            />
          </label>
          <div className="model-test-row">
            <button id="model-test" className="secondary" type="button" onClick={() => void form.fetchModels("manual")}>
              测试连接
            </button>
            <span className={`model-test-status ${form.status?.kind ?? ""}`}>{form.status?.message ?? ""}</span>
          </div>
          {modelChoices.length > 0 ? (
            <label className="model-field">
              <span>模型名称</span>
              <Select
                id="model-model"
                ariaLabel="模型名称"
                value={form.values.model}
                options={modelChoices.map((name) => ({ value: name, label: name }))}
                onChange={(value) => form.setField("model", value)}
                placeholder="请选择模型"
              />
            </label>
          ) : (
            <label className="model-field">
              <span>模型名称</span>
              <input
                id="model-model"
                placeholder="填写接口地址和 API Key 后自动加载，也可手动输入"
                value={form.values.model}
                onChange={(event) => form.setField("model", event.target.value)}
              />
            </label>
          )}
          <label className="model-field">
            <span>上下文窗口</span>
            <Select
              id="model-context"
              ariaLabel="上下文窗口"
              value={String(form.values.contextWindowTokens)}
              options={contextWindowOptions.map((option) => ({ value: String(option.tokens), label: option.label }))}
              onChange={(value) => form.setField("contextWindowTokens", Number(value))}
            />
          </label>
        </div>
        <div className="model-dialog-footer">
          <button className="secondary" type="button" data-close-model-dialog onClick={onClose}>取消</button>
          <button className="primary" id="model-save" type="button" disabled={form.saving} onClick={() => void form.save()}>
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

export function ModelDialog() {
  const { modelDialog, closeModelDialog } = useUi();
  if (!modelDialog.open) return null;
  return <ModelDialogBody editingId={modelDialog.editingId} onClose={closeModelDialog} />;
}
