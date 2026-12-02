import { describe, expect, it } from "vitest";

import {
  FALLBACK_PROVIDERS,
  findProviderOption,
  getFetchedModelOptions,
  resolveProviderOptions,
} from "../src/renderer/model-catalog";

describe("供应商模型目录", () => {
  it("目录为空时回退到内置供应商", () => {
    expect(resolveProviderOptions([])).toBe(FALLBACK_PROVIDERS);
    expect(resolveProviderOptions(null)).toBe(FALLBACK_PROVIDERS);
    expect(FALLBACK_PROVIDERS.map((provider) => provider.id)).toEqual(["openai", "deepseek", "zhipu", "xiaomi", "custom"]);
    expect(FALLBACK_PROVIDERS.every((provider) => !("models" in provider))).toBe(true);
  });

  it("目录有数据时优先使用服务端目录", () => {
    const catalog = [{ id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1" }];

    expect(resolveProviderOptions(catalog)).toBe(catalog);
  });

  it("模型选项来自实时获取的列表，编辑不在列表里的旧值会置顶保留", () => {
    expect(getFetchedModelOptions(null, "")).toEqual([]);
    expect(getFetchedModelOptions([], "old-model")).toEqual([]);
    expect(getFetchedModelOptions(["deepseek-flash", "deepseek-v4-pro"], "")).toEqual(["deepseek-flash", "deepseek-v4-pro"]);
    expect(getFetchedModelOptions(["deepseek-flash", "deepseek-v4-pro"], "deepseek-v4-pro")).toEqual(["deepseek-flash", "deepseek-v4-pro"]);
    expect(getFetchedModelOptions(["deepseek-flash", "deepseek-v4-pro"], "legacy-model")).toEqual(["legacy-model", "deepseek-flash", "deepseek-v4-pro"]);
  });

  it("可以按 id 查找供应商", () => {
    expect(findProviderOption(FALLBACK_PROVIDERS, "zhipu")?.label).toBe("智谱 GLM");
    expect(findProviderOption(FALLBACK_PROVIDERS, "xiaomi")).toEqual({
      id: "xiaomi",
      label: "小米 MiMo",
      baseUrl: "https://api.xiaomimimo.com/v1",
    });
    expect(findProviderOption(FALLBACK_PROVIDERS, "missing")).toBeNull();
  });
});
