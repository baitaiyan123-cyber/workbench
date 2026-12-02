// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ConnectorSelectionStore, ConnectorStore, resolveConnectors } from "../src/main/connector-store";
import { createMemorySecretStore } from "../src/main/connector-secrets";

const CONVERSATION_A = "11111111-1111-4111-8111-111111111111";
const CONVERSATION_B = "22222222-2222-4222-8222-222222222222";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "connectors-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("ConnectorStore", () => {
  it("增删改查往返", async () => {
    const file = join(root, "connectors.json");
    const store = new ConnectorStore(file);
    expect(await store.list()).toEqual([]);

    const added = await store.add("本地服务", "http://127.0.0.1:3000/mcp");
    expect(added).toEqual([{ name: "本地服务", url: "http://127.0.0.1:3000/mcp" }]);
    expect(await store.get("本地服务")).toEqual({ name: "本地服务", url: "http://127.0.0.1:3000/mcp" });
    expect(await store.get("无此连接器")).toBeNull();

    await store.add("局域网", "https://192.168.1.5:8080/sse");
    expect(await store.list()).toEqual([
      { name: "本地服务", url: "http://127.0.0.1:3000/mcp" },
      { name: "局域网", url: "https://192.168.1.5:8080/sse" },
    ]);

    const removed = await store.remove("本地服务");
    expect(removed).toEqual([{ name: "局域网", url: "https://192.168.1.5:8080/sse" }]);
    expect(await store.get("本地服务")).toBeNull();

    // 落盘后新实例可读到相同数据
    const reopened = new ConnectorStore(file);
    expect(await reopened.list()).toEqual([{ name: "局域网", url: "https://192.168.1.5:8080/sse" }]);
  });

  it("重名 add 抛连接器名称已存在", async () => {
    const store = new ConnectorStore(join(root, "connectors.json"));
    await store.add("助手", "http://127.0.0.1:3000/mcp");
    await expect(store.add("助手", "http://127.0.0.1:3001/mcp")).rejects.toThrow("连接器名称已存在");
  });

  it("名称去空格后校验 1-200 字符", async () => {
    const store = new ConnectorStore(join(root, "connectors.json"));
    await expect(store.add("   ", "http://127.0.0.1:3000/mcp")).rejects.toThrow("连接器名称无效");
    await expect(store.add("a".repeat(201), "http://127.0.0.1:3000/mcp")).rejects.toThrow("连接器名称无效");

    const added = await store.add("  助手  ", "http://127.0.0.1:3000/mcp");
    expect(added).toEqual([{ name: "助手", url: "http://127.0.0.1:3000/mcp" }]);
    await expect(store.add(" 助手", "http://127.0.0.1:3001/mcp")).rejects.toThrow("连接器名称已存在");
  });

  it("update 重命名成功且改后 get(旧名) 为空", async () => {
    const store = new ConnectorStore(join(root, "connectors.json"));
    await store.add("旧名", "http://127.0.0.1:3000/mcp");
    const updated = await store.update("旧名", "新名", "http://127.0.0.1:4000/mcp");
    expect(updated).toEqual([{ name: "新名", url: "http://127.0.0.1:4000/mcp" }]);
    expect(await store.get("旧名")).toBeNull();
    expect(await store.get("新名")).toEqual({ name: "新名", url: "http://127.0.0.1:4000/mcp" });
  });

  it("update 排除自身后查重", async () => {
    const store = new ConnectorStore(join(root, "connectors.json"));
    await store.add("助手", "http://127.0.0.1:3000/mcp");
    await store.add("副手", "http://127.0.0.1:3001/mcp");

    await expect(store.update("助手", "助手", "http://127.0.0.1:3002/mcp")).resolves.toEqual([
      { name: "助手", url: "http://127.0.0.1:3002/mcp" },
      { name: "副手", url: "http://127.0.0.1:3001/mcp" },
    ]);
    await expect(store.update("副手", "助手", "http://127.0.0.1:3003/mcp")).rejects.toThrow("连接器名称已存在");
  });

  it("remove 不存在的名字抛连接器不存在", async () => {
    const store = new ConnectorStore(join(root, "connectors.json"));
    await expect(store.remove("无此连接器")).rejects.toThrow("连接器不存在");
  });

  it("URL 校验接受本地与局域网地址", async () => {
    const store = new ConnectorStore(join(root, "connectors.json"));
    await expect(store.add("本机", "http://127.0.0.1:3000/mcp")).resolves.toEqual([
      { name: "本机", url: "http://127.0.0.1:3000/mcp" },
    ]);
    await expect(store.add("局域网", "https://192.168.1.5:8080/sse")).resolves.toEqual([
      { name: "本机", url: "http://127.0.0.1:3000/mcp" },
      { name: "局域网", url: "https://192.168.1.5:8080/sse" },
    ]);
  });

  it("URL 校验拒绝非法协议与非法地址", async () => {
    const store = new ConnectorStore(join(root, "connectors.json"));
    await expect(store.add("ftp", "ftp://x")).rejects.toThrow("连接器地址无效");
    await expect(store.add("垃圾", "not-a-url")).rejects.toThrow("连接器地址无效");
    await expect(store.add("空", "")).rejects.toThrow("连接器地址无效");
    expect(await store.list()).toEqual([]);

    await store.add("助手", "http://127.0.0.1:3000/mcp");
    await expect(store.update("助手", "助手", "ftp://x")).rejects.toThrow("连接器地址无效");
  });

  it("保存远程 MCP 自定义请求头时只把敏感值写入 SecretStore", async () => {
    const secrets = createMemorySecretStore();
    const store = new ConnectorStore(join(root, "connectors.json"), secrets);
    await store.addRemote({
      name: "自定义认证",
      url: "https://example.com/mcp",
      headers: [
        { name: "X-Organization", value: "demo", secret: false },
        { name: "X-Api-Token", value: "secret-token", secret: true },
      ],
    });

    const record = (await store.listRecords())[0];
    expect(record.remote?.headers?.["X-Organization"]).toBe("demo");
    const secretRef = record.remote?.headers?.["X-Api-Token"];
    expect(secretRef).toEqual(expect.objectContaining({ secretRef: expect.stringMatching(/^secret-/) }));
    expect(await secrets.get((secretRef as { secretRef: string }).secretRef)).toBe("secret-token");
  });

  it("编辑远程 MCP 时可以清空旧路径、Token 和请求头", async () => {
    const secrets = createMemorySecretStore();
    const store = new ConnectorStore(join(root, "connectors.json"), secrets);
    await store.addRemote({
      name: "可编辑",
      url: "https://example.com/old",
      path: "/old",
      token: "old-token",
      headers: [{ name: "X-Api-Token", value: "old-header", secret: true }],
    });
    const record = (await store.listRecords())[0];
    await store.updateRecord(record.id, { name: "可编辑", url: "https://example.com/new", path: "", token: "", headers: [] });
    const updated = (await store.listRecords())[0];
    expect(updated.remote).toEqual({ url: "https://example.com/new" });
    expect(await secrets.get((record.remote?.tokenRef as string))).toBeNull();
  });
});

describe("ConnectorSelectionStore", () => {
  it("按会话存取且 set 空数组清掉该会话", async () => {
    const selections = new ConnectorSelectionStore(join(root, "selections.json"));
    await selections.set(CONVERSATION_A, ["助手", "副手"]);
    await selections.set(CONVERSATION_B, ["助手"]);
    expect(await selections.get(CONVERSATION_A)).toEqual(["助手", "副手"]);
    expect(await selections.get(CONVERSATION_B)).toEqual(["助手"]);

    await selections.set(CONVERSATION_A, []);
    expect(await selections.get(CONVERSATION_A)).toEqual([]);
    expect(await selections.get(CONVERSATION_B)).toEqual(["助手"]);
  });

  it("removeConnector 从所有会话移除", async () => {
    const selections = new ConnectorSelectionStore(join(root, "selections.json"));
    await selections.set(CONVERSATION_A, ["助手", "副手"]);
    await selections.set(CONVERSATION_B, ["助手"]);
    await selections.removeConnector("助手");
    expect(await selections.get(CONVERSATION_A)).toEqual(["副手"]);
    expect(await selections.get(CONVERSATION_B)).toEqual([]);
  });

  it("renameConnector 全部改名", async () => {
    const selections = new ConnectorSelectionStore(join(root, "selections.json"));
    await selections.set(CONVERSATION_A, ["助手", "副手"]);
    await selections.set(CONVERSATION_B, ["助手"]);
    await selections.renameConnector("助手", "总管");
    expect(await selections.get(CONVERSATION_A)).toEqual(["总管", "副手"]);
    expect(await selections.get(CONVERSATION_B)).toEqual(["总管"]);
  });

  it("非法会话 ID 返回空", async () => {
    const selections = new ConnectorSelectionStore(join(root, "selections.json"));
    expect(await selections.get("not-a-conversation")).toEqual([]);
    await expect(selections.set("not-a-conversation", ["助手"])).rejects.toThrow("会话 ID 无效");
  });
});

describe("resolveConnectors", () => {
  it("跳过已删除的名字、保留顺序", async () => {
    const store = new ConnectorStore(join(root, "connectors.json"));
    await store.add("助手", "http://127.0.0.1:3000/mcp");
    await store.add("副手", "http://127.0.0.1:3001/mcp");
    await store.add("旧名", "http://127.0.0.1:3002/mcp");
    await store.remove("旧名");
    await store.update("副手", "总管", "https://192.168.1.5:8080/sse");

    const resolved = await resolveConnectors(store, ["总管", "旧名", "助手", "副手"]);
    expect(resolved).toEqual([
      { name: "总管", url: "https://192.168.1.5:8080/sse" },
      { name: "助手", url: "http://127.0.0.1:3000/mcp" },
    ]);
  });
});
