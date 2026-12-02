import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export type ApiKeyCipher = {
  encrypt(value: string): string;
  decrypt(value: string): string;
};

export type ModelSaveInput = {
  name: string;
  provider: string;
  baseUrl: string;
  model: string;
  contextWindowTokens: number;
  apiKey: string;
};

export type ModelView = {
  id: string;
  name: string;
  provider: string;
  baseUrl: string;
  model: string;
  contextWindowTokens: number;
};

export type ModelProfile = ModelView & { apiKey: string };

export type ModelList = {
  activeModelId: string | null;
  models: ModelView[];
};

type StoredModel = ModelView & { apiKey: string };
type StoredFile = { activeModelId: string | null; models: StoredModel[] };

const BASE_URL_PATTERN = /^https?:\/\/.+/;

function toView({ apiKey: _apiKey, ...view }: StoredModel): ModelView {
  return view;
}

function toList(file: StoredFile): ModelList {
  const activeModelId = file.models.some((model) => model.id === file.activeModelId)
    ? file.activeModelId
    : null;
  return { activeModelId, models: file.models.map(toView) };
}

type ModelFields = Omit<StoredModel, "id" | "apiKey">;

function normalizeFields(input: ModelSaveInput): ModelFields {
  const baseUrl = String(input?.baseUrl ?? "").trim().replace(/\/+$/, "");
  const model = String(input?.model ?? "").trim();
  const name = String(input?.name ?? "").trim() || model;
  const provider = String(input?.provider ?? "").trim() || "custom";
  const contextWindowTokens = Math.floor(Number(input?.contextWindowTokens));
  if (!BASE_URL_PATTERN.test(baseUrl)) throw new Error("接口地址必须以 http:// 或 https:// 开头");
  if (!model) throw new Error("模型名称不能为空");
  if (!Number.isFinite(contextWindowTokens) || contextWindowTokens <= 0) throw new Error("上下文窗口必须为正整数");
  return { name, provider, baseUrl, model, contextWindowTokens };
}

function isStoredModel(value: unknown): value is StoredModel {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === "string"
    && typeof record.name === "string"
    && typeof record.provider === "string"
    && typeof record.baseUrl === "string"
    && typeof record.model === "string"
    && typeof record.apiKey === "string"
    && typeof record.contextWindowTokens === "number";
}

export class ModelStore {
  constructor(
    private readonly filePath: string,
    private readonly cipher: ApiKeyCipher,
  ) {}

  private async read(): Promise<StoredFile> {
    try {
      const parsed = JSON.parse(await readFile(this.filePath, "utf8")) as Partial<StoredFile>;
      return {
        activeModelId: typeof parsed.activeModelId === "string" ? parsed.activeModelId : null,
        models: Array.isArray(parsed.models) ? parsed.models.filter(isStoredModel) : [],
      };
    } catch {
      return { activeModelId: null, models: [] };
    }
  }

  private async write(file: StoredFile): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, JSON.stringify(file, null, 2), { mode: 0o600 });
  }

  async list(): Promise<ModelList> {
    return toList(await this.read());
  }

  async getProfile(modelId: string): Promise<ModelProfile | null> {
    const file = await this.read();
    const model = file.models.find((item) => item.id === modelId);
    if (!model) return null;
    try {
      return { ...toView(model), apiKey: this.cipher.decrypt(model.apiKey) };
    } catch {
      throw new Error("无法解密 API Key，请重新配置模型");
    }
  }

  async getActive(): Promise<ModelProfile | null> {
    const file = await this.read();
    const active = file.models.find((model) => model.id === file.activeModelId);
    if (!active) return null;
    return this.getProfile(active.id);
  }

  async save(input: ModelSaveInput): Promise<ModelList> {
    const apiKey = String(input?.apiKey ?? "").trim();
    if (!apiKey) throw new Error("API Key 不能为空");
    const fields = normalizeFields(input);
    const file = await this.read();
    const stored: StoredModel = {
      id: randomUUID(),
      ...fields,
      apiKey: this.cipher.encrypt(apiKey),
    };
    const next: StoredFile = {
      activeModelId: stored.id,
      models: [...file.models, stored],
    };
    await this.write(next);
    return toList(next);
  }

  async update(modelId: string, input: ModelSaveInput): Promise<ModelList> {
    const fields = normalizeFields(input);
    const file = await this.read();
    const index = file.models.findIndex((model) => model.id === modelId);
    if (index === -1) throw new Error("模型不存在");
    const apiKey = String(input?.apiKey ?? "").trim();
    const existing = file.models[index];
    const stored: StoredModel = {
      id: existing.id,
      ...fields,
      apiKey: apiKey ? this.cipher.encrypt(apiKey) : existing.apiKey,
    };
    const next: StoredFile = {
      activeModelId: file.activeModelId,
      models: file.models.map((model, itemIndex) => (itemIndex === index ? stored : model)),
    };
    await this.write(next);
    return toList(next);
  }

  async setActive(modelId: string | null): Promise<ModelList> {
    const file = await this.read();
    if (modelId !== null && !file.models.some((model) => model.id === modelId)) {
      throw new Error("模型不存在");
    }
    const next: StoredFile = { ...file, activeModelId: modelId };
    await this.write(next);
    return toList(next);
  }

  async delete(modelId: string): Promise<ModelList> {
    const file = await this.read();
    if (!file.models.some((model) => model.id === modelId)) {
      throw new Error("模型不存在");
    }
    if (file.activeModelId === modelId) {
      throw new Error("正在使用的模型无法删除，请先切换到其他模型");
    }
    const next: StoredFile = {
      activeModelId: file.activeModelId,
      models: file.models.filter((model) => model.id !== modelId),
    };
    await this.write(next);
    return toList(next);
  }
}
