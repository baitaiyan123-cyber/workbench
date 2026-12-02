import { useCallback, useRef, useState } from "react";

import { findProviderOption } from "../model-catalog";
import type { ModelList, ModelView, ProviderModelCatalog } from "../types";
import { useNotify } from "../store";

export type ModelFormValues = {
  provider: string;
  baseUrl: string;
  model: string;
  contextWindowTokens: number;
  apiKey: string;
};

export type ModelTestStatus = { kind: "pending" | "ok" | "error"; message: string } | null;

const CONTEXT_WINDOW_OPTIONS = [
  { tokens: 300_000, label: "300K" },
  { tokens: 600_000, label: "600K" },
  { tokens: 1_000_000, label: "1M" },
];

export function getContextWindowOptions(current: number): Array<{ tokens: number; label: string }> {
  if (CONTEXT_WINDOW_OPTIONS.some((option) => option.tokens === current)) return CONTEXT_WINDOW_OPTIONS;
  return [{ tokens: current, label: `${Math.round(current / 1000)}K` }, ...CONTEXT_WINDOW_OPTIONS];
}

function buildInitialValues(editingId: string | null, models: ModelView[], providers: ProviderModelCatalog[]): ModelFormValues {
  if (editingId) {
    const model = models.find((item) => item.id === editingId);
    if (model) {
      const providerId = findProviderOption(providers, model.provider) ? model.provider : "custom";
      return {
        provider: providerId,
        baseUrl: model.baseUrl,
        model: model.model,
        contextWindowTokens: model.contextWindowTokens,
        apiKey: "",
      };
    }
  }
  const fallback = providers[0] ?? { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1" };
  return { provider: fallback.id, baseUrl: fallback.baseUrl, model: "", contextWindowTokens: 300_000, apiKey: "" };
}

export type UseModelFormResult = {
  values: ModelFormValues;
  fetchedModels: string[] | null;
  status: ModelTestStatus;
  saving: boolean;
  setField: <K extends keyof ModelFormValues>(key: K, value: ModelFormValues[K]) => void;
  changeProvider: (providerId: string) => void;
  fetchModels: (trigger: "auto" | "manual") => Promise<void>;
  save: () => Promise<void>;
};

export function useModelForm({
  editingId,
  models,
  providers,
  onSaved,
  onClose,
}: {
  editingId: string | null;
  models: ModelView[];
  providers: ProviderModelCatalog[];
  onSaved: (list: ModelList, wasEditing: boolean) => void;
  onClose: () => void;
}): UseModelFormResult {
  const notify = useNotify();
  const [values, setValues] = useState<ModelFormValues>(() => buildInitialValues(editingId, models, providers));
  const valuesRef = useRef(values);
  const [fetchedModels, setFetchedModels] = useState<string[] | null>(null);
  const [status, setStatus] = useState<ModelTestStatus>(null);
  const [saving, setSaving] = useState(false);
  const seqRef = useRef(0);

  const update = useCallback((patch: Partial<ModelFormValues>) => {
    const next = { ...valuesRef.current, ...patch };
    valuesRef.current = next;
    setValues(next);
  }, []);

  const setField = useCallback(<K extends keyof ModelFormValues>(key: K, value: ModelFormValues[K]) => {
    update({ [key]: value } as Partial<ModelFormValues>);
  }, [update]);

  const fetchModels = useCallback(async (trigger: "auto" | "manual") => {
    const baseUrl = valuesRef.current.baseUrl.trim();
    const apiKey = valuesRef.current.apiKey.trim();
    if (!/^https?:\/\/.+/.test(baseUrl)) {
      if (trigger === "manual") setStatus({ kind: "error", message: "接口地址必须以 http:// 或 https:// 开头" });
      return;
    }
    if (!apiKey && !editingId) {
      setStatus(trigger === "auto"
        ? { kind: "pending", message: "填写 API Key 后将自动加载模型" }
        : { kind: "error", message: "请输入 API Key" });
      return;
    }
    const seq = ++seqRef.current;
    const snapshot = `${baseUrl}\n${apiKey}`;
    setStatus({ kind: "pending", message: "正在获取模型列表…" });
    try {
      const result = await window.agentDesktop.testModel({ baseUrl, apiKey, ...(editingId ? { modelId: editingId } : {}) });
      const latest = valuesRef.current;
      if (seq !== seqRef.current || `${latest.baseUrl.trim()}\n${latest.apiKey.trim()}` !== snapshot) return;
      if (!result.ok) {
        setFetchedModels(null);
        setStatus({ kind: "error", message: result.message });
        return;
      }
      const models = Array.isArray(result.models) ? result.models : [];
      setFetchedModels(models);
      if (!valuesRef.current.model && models.length > 0) update({ model: models[0] });
      setStatus({ kind: "ok", message: models.length > 0 ? `已加载 ${models.length} 个可用模型` : "已连接，但供应商未返回模型列表" });
    } catch (error) {
      const latest = valuesRef.current;
      if (seq !== seqRef.current || `${latest.baseUrl.trim()}\n${latest.apiKey.trim()}` !== snapshot) return;
      setFetchedModels(null);
      setStatus({ kind: "error", message: error instanceof Error ? error.message : "获取模型列表失败" });
    }
  }, [editingId, update]);

  const changeProvider = useCallback((providerId: string) => {
    const provider = findProviderOption(providers, providerId);
    update({ provider: providerId, baseUrl: provider?.baseUrl ?? valuesRef.current.baseUrl, model: "" });
    setFetchedModels(null);
    setStatus(null);
    void fetchModels("auto");
  }, [fetchModels, providers, update]);

  const save = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    const current = valuesRef.current;
    try {
      const input = {
        name: current.model,
        provider: current.provider,
        baseUrl: current.baseUrl,
        model: current.model,
        contextWindowTokens: current.contextWindowTokens,
        apiKey: current.apiKey.trim(),
      };
      const list = editingId
        ? await window.agentDesktop.updateModel(editingId, input)
        : await window.agentDesktop.saveModel(input);
      onSaved(list, editingId !== null);
      onClose();
    } catch (error) {
      notify("error", "保存模型失败", error instanceof Error ? error.message : "无法保存模型");
    } finally {
      setSaving(false);
    }
  }, [editingId, notify, onClose, onSaved, saving]);

  return { values, fetchedModels, status, saving, setField, changeProvider, fetchModels, save };
}
