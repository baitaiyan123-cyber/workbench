import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { ModelStore, type ApiKeyCipher } from "../src/main/model-store";

const cipher: ApiKeyCipher = {
  encrypt: (value) => `enc:${Buffer.from(value, "utf8").toString("base64")}`,
  decrypt: (value) => Buffer.from(value.replace(/^enc:/, ""), "base64").toString("utf8"),
};

const modelInput = {
  name: "DeepSeek",
  provider: "deepseek",
  baseUrl: "https://api.deepseek.com/v1",
  model: "deepseek-chat",
  contextWindowTokens: 64_000,
  apiKey: "sk-secret-value",
};

async function createStore() {
  const root = await mkdtemp(join(tmpdir(), "agent-model-store-"));
  return { root, store: new ModelStore(join(root, "models.json"), cipher) };
}

describe("本地模型配置存储", () => {
  it("保存模型时加密 API Key 且列表不返回密钥", async () => {
    const { root, store } = await createStore();

    const result = await store.save(modelInput);

    expect(result.models).toHaveLength(1);
    expect(result.activeModelId).toBe(result.models[0].id);
    expect(result.models[0]).not.toHaveProperty("apiKey");
    const raw = await readFile(join(root, "models.json"), "utf8");
    expect(raw).not.toContain("sk-secret-value");
    expect(raw).toContain("enc:");
  });

  it("读取当前模型时解密 API Key", async () => {
    const { store } = await createStore();
    await store.save(modelInput);

    const active = await store.getActive();

    expect(active?.apiKey).toBe("sk-secret-value");
    expect(active?.model).toBe("deepseek-chat");
    expect(active?.contextWindowTokens).toBe(64_000);
  });

  it("可以切换当前模型和恢复默认模型", async () => {
    const { store } = await createStore();
    const first = await store.save(modelInput);
    const second = await store.save({ ...modelInput, name: "智谱", model: "glm-4.5" });

    await store.setActive(first.models[0].id);
    expect((await store.getActive())?.model).toBe("deepseek-chat");

    await store.setActive(second.models[1].id);
    expect((await store.getActive())?.model).toBe("glm-4.5");

    await store.setActive(null);
    expect(await store.getActive()).toBeNull();
  });

  it("拒绝无效的接口地址、密钥和上下文窗口", async () => {
    const { store } = await createStore();

    await expect(store.save({ ...modelInput, baseUrl: "ftp://example.com" })).rejects.toThrow("接口地址");
    await expect(store.save({ ...modelInput, apiKey: "   " })).rejects.toThrow("API Key");
    await expect(store.save({ ...modelInput, contextWindowTokens: 0 })).rejects.toThrow("上下文窗口");
  });

  it("编辑模型时留空 API Key 会保留原密钥", async () => {
    const { store } = await createStore();
    const saved = await store.save(modelInput);
    const id = saved.models[0].id;

    const result = await store.update(id, { ...modelInput, name: "DeepSeek V4", model: "deepseek-v4-pro", apiKey: "   " });

    expect(result.models).toHaveLength(1);
    expect(result.models[0].name).toBe("DeepSeek V4");
    expect(result.models[0].model).toBe("deepseek-v4-pro");
    expect(result.activeModelId).toBe(id);
    expect((await store.getProfile(id))?.apiKey).toBe("sk-secret-value");
  });

  it("编辑模型时可以替换 API Key", async () => {
    const { store } = await createStore();
    const saved = await store.save(modelInput);
    const id = saved.models[0].id;

    await store.update(id, { ...modelInput, apiKey: "sk-new-key" });

    expect((await store.getProfile(id))?.apiKey).toBe("sk-new-key");
  });

  it("编辑不存在的模型时拒绝", async () => {
    const { store } = await createStore();

    await expect(store.update("missing-model", modelInput)).rejects.toThrow("模型不存在");
    expect(await store.getProfile("missing-model")).toBeNull();
  });

  it("可以删除未使用的模型", async () => {
    const { store } = await createStore();
    await store.save(modelInput);
    const second = await store.save({ ...modelInput, name: "智谱", model: "glm-4.5" });
    const activeId = second.activeModelId!;
    const targetId = second.models.find((model) => model.id !== activeId)!.id;

    const result = await store.delete(targetId);

    expect(result.models.map((model) => model.id)).toEqual([activeId]);
    expect(result.activeModelId).toBe(activeId);
  });

  it("拒绝删除正在使用的模型", async () => {
    const { store } = await createStore();
    const saved = await store.save(modelInput);
    const activeId = saved.activeModelId!;

    await expect(store.delete(activeId)).rejects.toThrow("正在使用的模型无法删除");
    expect((await store.list()).models).toHaveLength(1);
  });
});
