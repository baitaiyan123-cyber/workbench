// @vitest-environment node
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { migrateConnectorRecords, migrateRemoteRecords, McpConfigStore, McpStateStore, resolveMcpServerSecrets } from "../src/main/mcp-config-store";
import { parseMcpConfig, type McpConfigDocument } from "../src/main/mcp-config";
import { createMemorySecretStore } from "../src/main/connector-secrets";
import type { ConnectorRecord } from "../src/main/connector-types";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mcp-config-store-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function document(serverUrl = "https://example.com/mcp"): McpConfigDocument {
  return {
    mcpServers: {
      search: {
        type: "streamable-http",
        url: serverUrl,
        headers: { Authorization: "Bearer ${secret:search-token}" },
      },
    },
  };
}

function remoteRecord(overrides: Partial<ConnectorRecord> = {}): ConnectorRecord {
  return {
    id: "connector-1",
    name: "search",
    source: "remote",
    transport: "sse",
    desiredEnabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    remote: {
      url: "https://example.com",
      path: "/mcp",
      tokenRef: "named-token",
      headers: {
        "X-Secret": { secretRef: "header-token" },
        "X-Plain": "plain-value",
      },
    },
    ...overrides,
  };
}

describe("McpConfigStore", () => {
  it("saves atomically with a stable format and backs up the previous bytes", async () => {
    const file = join(root, "nested", "mcp.json");
    const store = new McpConfigStore(file);
    const first = document();
    const second = document("https://example.com/second");

    await store.save(first);
    expect(await readFile(file, "utf8")).toBe(`${JSON.stringify(first, null, 2)}\n`);
    await expect(stat(`${file}.bak`)).rejects.toThrow();

    const firstSource = await readFile(file, "utf8");
    await store.save(second);

    expect(await readFile(file, "utf8")).toBe(`${JSON.stringify(second, null, 2)}\n`);
    expect(await readFile(`${file}.bak`, "utf8")).toBe(firstSource);
    expect((await readdir(join(root, "nested"))).filter((name) => name.includes(".tmp"))).toEqual([]);
  });

  it("returns formatted empty source when missing and raw source when malformed", async () => {
    const file = join(root, "mcp.json");
    const store = new McpConfigStore(file);

    const missing = await store.read();
    expect(missing.mtimeMs).toBeNull();
    expect(JSON.parse(missing.source)).toEqual({ mcpServers: {} });
    expect(missing.source.endsWith("\n")).toBe(true);

    const malformed = "{\n  nope\n";
    await writeFile(file, malformed);
    const malformedResult = await store.read();
    expect(malformedResult.source).toBe(malformed);
    expect(malformedResult.mtimeMs).toBe((await stat(file)).mtimeMs);
  });

  it("detects changes from an mtime snapshot", async () => {
    const file = join(root, "mcp.json");
    const store = new McpConfigStore(file);
    await store.save(document());
    const snapshot = await store.read();

    expect(await store.hasChanged(snapshot.mtimeMs)).toBe(false);
    expect(await store.hasChanged((snapshot.mtimeMs ?? 0) + 1)).toBe(true);
    expect(await store.hasChanged(null)).toBe(true);
  });

  it("imports valid JSON and rejects malformed source without replacing the file", async () => {
    const file = join(root, "mcp.json");
    const store = new McpConfigStore(file);
    await store.save(document());
    const previous = await readFile(file, "utf8");

    await store.importSource(JSON.stringify(document("https://example.com/imported")));
    expect(JSON.parse(await readFile(file, "utf8")).mcpServers.search.url).toBe("https://example.com/imported");

    await expect(store.importSource("{ broken")).rejects.toThrow(/JSON/i);
    expect(await readFile(file, "utf8")).not.toBe(previous);
    expect(JSON.parse(await readFile(file, "utf8")).mcpServers.search.url).toBe("https://example.com/imported");
  });

  it("does not overwrite the file when parsed config contains errors", async () => {
    const file = join(root, "mcp.json");
    const store = new McpConfigStore(file);
    await store.save(document());
    const previous = await readFile(file, "utf8");
    const parsed = parseMcpConfig(JSON.stringify({ mcpServers: { broken: { url: "not-a-url" } } }));

    await expect(store.saveParsed(parsed)).rejects.toThrow(/diagnostic|error/i);
    expect(await readFile(file, "utf8")).toBe(previous);
  });

  it("exports references without resolving or injecting secret values", () => {
    const store = new McpConfigStore(join(root, "mcp.json"));
    const exportDocument = document();
    exportDocument.mcpServers.search.env = {
      TOKEN: "${secret:env-token}",
      MODE: "dev",
    };
    const value = store.exportSource(exportDocument, true);
    const unredacted = store.exportSource(exportDocument, false);

    expect(value).toContain("${secret:search-token}");
    expect(value).toContain("${secret:env-token}");
    expect(unredacted).toContain("${secret:search-token}");
    expect(unredacted).toContain("${secret:env-token}");
    expect(value).not.toContain("secret-token");
    expect(unredacted).not.toContain("secret-token");
  });
});

describe("MCP secret and state helpers", () => {
  it("resolves secret references to strings without changing the stored config", async () => {
    const secrets = createMemorySecretStore();
    await secrets.set("token", "resolved-secret");
    const config = { url: "https://example.com", headers: { Authorization: "Bearer ${secret:token}" } };

    await expect(resolveMcpServerSecrets(config, secrets)).resolves.toEqual({
      url: "https://example.com",
      headers: { Authorization: "Bearer resolved-secret" },
    });
    expect(config.headers.Authorization).toBe("Bearer ${secret:token}");
  });

  it("persists enabled state by service name", async () => {
    const store = new McpStateStore(join(root, "mcp-state.json"));

    await store.set("search", true);
    await store.set("calendar", false);

    expect(await store.list()).toEqual({ search: true, calendar: false });
  });
});

describe("migrateRemoteRecords", () => {
  it("maps remote transport, token refs, header refs, plain headers, and path safely", () => {
    const result = migrateRemoteRecords([remoteRecord()]);

    expect(result.mcpServers.search).toEqual({
      type: "sse",
      url: "https://example.com/mcp",
      headers: {
        Authorization: "Bearer ${secret:named-token}",
        "X-Secret": "${secret:header-token}",
        "X-Plain": "plain-value",
      },
    });
  });

  it("does not duplicate a path already present in the URL", () => {
    const result = migrateRemoteRecords([remoteRecord({ remote: { url: "https://example.com/mcp", path: "/mcp" } })]);

    expect(result.mcpServers.search.url).toBe("https://example.com/mcp");
  });

  it("normalizes a relative legacy path before joining it to the URL", () => {
    const result = migrateRemoteRecords([remoteRecord({ remote: { url: "https://example.com", path: "mcp" } })]);

    expect(result.mcpServers.search.url).toBe("https://example.com/mcp");
  });

  it("safely preserves prototype-like service names", () => {
    const result = migrateRemoteRecords([
      remoteRecord({ id: "proto", name: "__proto__", remote: { url: "https://example.com/proto" } }),
      remoteRecord({ id: "constructor", name: "constructor", remote: { url: "https://example.com/constructor" } }),
    ]);

    expect(Object.getPrototypeOf(result.mcpServers)).toBeNull();
    expect(Object.keys(result.mcpServers)).toEqual(["__proto__", "constructor"]);
    expect(result.mcpServers["__proto__"].url).toBe("https://example.com/proto");
    expect(result.mcpServers["constructor"].url).toBe("https://example.com/constructor");
  });
});

describe("migrateConnectorRecords", () => {
  it("migrates imported package records into mcp.json command entries", () => {
    const record: ConnectorRecord = {
      id: "package-1",
      name: "Local package",
      source: "package",
      transport: "stdio",
      desiredEnabled: false,
      createdAt: "now",
      updatedAt: "now",
      package: {
        packagePath: "/tmp/connectors/package-1/package",
        runtime: "node",
        command: "node",
        args: ["dist/index.js"],
        cwd: ".",
        env: { TOKEN: { secretRef: "token-ref" } },
        installState: "ready",
      },
    };

    expect(migrateConnectorRecords([record]).mcpServers["Local package"]).toMatchObject({
      command: "node",
      args: ["dist/index.js"],
      env: { TOKEN: "${secret:token-ref}" },
      "x-agent-workbench": {
        source: "package",
        packagePath: "/tmp/connectors/package-1/package",
        runtime: "node",
        installState: "ready",
      },
    });
  });
});
