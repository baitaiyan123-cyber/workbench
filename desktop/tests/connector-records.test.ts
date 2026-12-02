// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ConnectorStore, ConnectorSelectionStore } from "../src/main/connector-store";
import { createMemorySecretStore } from "../src/main/connector-secrets";

const CONVERSATION_ID = "11111111-1111-4111-8111-111111111111";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "connector-records-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("stable connector records", () => {
  it("adds a remote connector with a stable id and enabled default", async () => {
    const store = new ConnectorStore(join(root, "connectors.json"), createMemorySecretStore());

    const records = await store.addRemote({
      name: "搜索",
      url: "http://127.0.0.1:3000/mcp?role=Developer",
      token: "secret-token",
    });

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      name: "搜索",
      source: "remote",
      transport: "streamable-http",
      desiredEnabled: true,
      remote: { url: "http://127.0.0.1:3000/mcp?role=Developer" },
    });
    expect(records[0].id).toEqual(expect.any(String));
    expect(await readFile(join(root, "connectors.json"), "utf8")).not.toContain("secret-token");
  });

  it("imports a local package disabled by default", async () => {
    const store = new ConnectorStore(join(root, "connectors.json"), createMemorySecretStore());

    const records = await store.importPackage({
      name: "DeepSeek",
      packagePath: "/tmp/deepseek",
      runtime: "node",
      transport: "stdio",
      command: "node",
      args: ["dist/index.js"],
      cwd: ".",
      env: { DEEPSEEK_API_KEY: { secretRef: "secret-1" } },
    });

    expect(records[0]).toMatchObject({
      name: "DeepSeek",
      source: "package",
      transport: "stdio",
      desiredEnabled: false,
      package: { packagePath: "/tmp/deepseek", command: "node", args: ["dist/index.js"] },
    });
  });

  it("migrates the legacy name and URL array to remote records", async () => {
    const file = join(root, "connectors.json");
    await writeFile(file, JSON.stringify([{ name: "旧搜索", url: "https://example.com/mcp" }]));
    const store = new ConnectorStore(file, createMemorySecretStore());

    const records = await store.listRecords();

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      name: "旧搜索",
      source: "remote",
      transport: "streamable-http",
      desiredEnabled: true,
      remote: { url: "https://example.com/mcp" },
    });
    expect(records[0].id).toEqual(expect.any(String));
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(records);
  });

  it("keeps connector id stable when a record is renamed", async () => {
    const store = new ConnectorStore(join(root, "connectors.json"), createMemorySecretStore());
    const [created] = await store.addRemote({ name: "旧名", url: "https://example.com/mcp" });

    const updated = await store.updateRecord(created.id, { name: "新名", url: "https://example.com/new-mcp" });

    expect(updated[0].id).toBe(created.id);
    expect(updated[0].name).toBe("新名");
  });
});

describe("connector selections by id", () => {
  it("removes deleted ids without renaming selected ids", async () => {
    const selections = new ConnectorSelectionStore(join(root, "selections.json"));
    await selections.set(CONVERSATION_ID, ["connector-a", "connector-b"]);

    await selections.removeConnector("connector-a");

    expect(await selections.get(CONVERSATION_ID)).toEqual(["connector-b"]);
  });
});
