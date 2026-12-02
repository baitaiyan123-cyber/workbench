import type { ProviderModelCatalog } from "./types";

export const FALLBACK_PROVIDERS: ProviderModelCatalog[] = [
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1" },
  { id: "zhipu", label: "智谱 GLM", baseUrl: "https://open.bigmodel.cn/api/paas/v4" },
  { id: "xiaomi", label: "小米 MiMo", baseUrl: "https://api.xiaomimimo.com/v1" },
  { id: "custom", label: "自定义", baseUrl: "" },
];

export function resolveProviderOptions(providers: ProviderModelCatalog[] | null | undefined): ProviderModelCatalog[] {
  return providers && providers.length > 0 ? providers : FALLBACK_PROVIDERS;
}

export function findProviderOption(providers: ProviderModelCatalog[], providerId: string): ProviderModelCatalog | null {
  return providers.find((provider) => provider.id === providerId) ?? null;
}

export function getFetchedModelOptions(models: string[] | null, currentModel: string): string[] {
  if (!models || models.length === 0) return [];
  const current = currentModel.trim();
  if (current && !models.includes(current)) return [current, ...models];
  return [...models];
}
