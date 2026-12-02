import { describe, expect, it } from "vitest";
import { findTokenOutsideJsonString, normalizeMcpServer, parseMcpConfig } from "../src/main/mcp-config";
import type { McpServerConfig } from "../src/main/mcp-config";

describe("parseMcpConfig", () => {
  it("normalizes legacy SSE and URL-only servers", () => {
    const result = parseMcpConfig(JSON.stringify({
      mcpServers: {
        search: { url: "https://example.com/mcp" },
        legacy: { type: "sse", url: "https://example.com/sse" },
      },
    }));

    expect(result.diagnostics).toEqual([]);
    expect(result.document.mcpServers.search.type).toBe("streamable-http");
    expect(result.document.mcpServers.legacy.type).toBe("sse");
  });

  it("reports URL and header errors without dropping valid services", () => {
    const result = parseMcpConfig(JSON.stringify({
      mcpServers: {
        broken: {
          url: "ftp://example.com/mcp",
          headers: { "Bad Header": "value" },
        },
        valid: { url: "https://example.com/mcp" },
      },
    }));

    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "mcpServers.broken.url", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.broken.headers.Bad Header", severity: "error" }),
    ]));
    expect(result.document.mcpServers.valid).toEqual({
      url: "https://example.com/mcp",
      type: "streamable-http",
    });
  });

  it("warns on unknown fields and extracts ordered unique secret references", () => {
    const result = parseMcpConfig(JSON.stringify({
      extra: true,
      mcpServers: {
        search: {
          url: "https://example.com/mcp",
          headers: {
            Authorization: "Bearer ${secret:search-token}",
            Duplicate: "${secret:other} ${secret:search-token}",
          },
          unknown: "${secret:last}",
        },
      },
    }));

    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "extra", severity: "warning" }),
      expect.objectContaining({ path: "mcpServers.search.unknown", severity: "warning" }),
    ]));
    expect(result.document.extra).toBe(true);
    expect(result.document.mcpServers.search.unknown).toBe("${secret:last}");
    expect(result.secretRefs).toEqual(["search-token", "other", "last"]);
  });

  it("turns JSON syntax errors into an error result with an empty document", () => {
    expect(parseMcpConfig("{ nope")).toEqual({
      document: { mcpServers: {} },
      diagnostics: [expect.objectContaining({ severity: "error", line: 1, column: 3 })],
      secretRefs: [],
    });
  });

  it("reports a 1-based location for empty JSON input", () => {
    const result = parseMcpConfig("");

    expect(result.diagnostics).toEqual([
      expect.objectContaining({ severity: "error", line: 1, column: 1 }),
    ]);
  });

  it("reports the EOF location for a truncated multiline JSON document", () => {
    const source = "{\n  \"mcpServers\": {";
    const result = parseMcpConfig(source);

    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        severity: "error",
        line: 2,
        column: source.length - source.lastIndexOf("\n"),
      }),
    ]);
  });

  it("locates an unexpected token across LF, CRLF, and CR lines", () => {
    for (const newline of ["\n", "\r\n", "\r"]) {
      const source = `{${newline}  "x": }`;
      const result = parseMcpConfig(source);

      expect(result.diagnostics).toEqual([
        expect.objectContaining({ severity: "error", line: 2, column: 8 }),
      ]);
    }
  });

  it("skips a matching token inside a JSON string", () => {
    const source = "{\"x\":\"}\",\"y\": }";
    const result = parseMcpConfig(source);

    expect(result.diagnostics).toEqual([
      expect.objectContaining({ severity: "error", line: 1, column: 15 }),
    ]);
  });

  it("handles escaped quotes while skipping JSON strings", () => {
    const source = "{\"x\":\"\\\"}\",\"y\": }";
    const result = parseMcpConfig(source);

    expect(result.diagnostics).toEqual([
      expect.objectContaining({ severity: "error", line: 1, column: 17 }),
    ]);
  });

  it("uses EOF fallback when no token exists outside JSON strings", () => {
    const source = "{\"x\":\"}\"";
    expect(findTokenOutsideJsonString(source, "}")).toBe(-1);

    const result = parseMcpConfig(source);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ severity: "error", line: 1, column: source.length + 1 }),
    ]);
  });

  it("reports an empty server name with a readable error path", () => {
    const result = parseMcpConfig(JSON.stringify({
      mcpServers: { "": { url: "https://example.com/mcp" } },
    }));

    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "mcpServers.", severity: "error" }),
    ]));
  });

  it("normalizes URL servers into remote runtime targets", () => {
    const target = normalizeMcpServer("search", {
      url: "https://example.com/mcp",
      type: "sse",
      headers: { Authorization: "Bearer token" },
      path: "/events",
    });

    expect(target).toMatchObject({
      id: "mcp-2419329067823cab5b4e5ac5dd18a6ab",
      name: "search",
      source: "remote",
      transport: "sse",
      url: "https://example.com/mcp",
      headers: { Authorization: "Bearer token" },
      path: "/events",
    });
    expect(target.id).toMatch(/^mcp-[a-f0-9]{32}$/);
  });

  it("normalizes command servers into stdio runtime targets", () => {
    const target = normalizeMcpServer("local", {
      command: "node",
      args: ["server.js"],
      cwd: "servers",
      env: { MCP_TOKEN: "${secret:token}", MODE: "dev" },
    });

    expect(target).toMatchObject({
      name: "local",
      source: "remote",
      transport: "stdio",
      command: "node",
      args: ["server.js"],
      cwd: "servers",
      env: { MCP_TOKEN: "${secret:token}", MODE: "dev" },
    });
    expect(target.id).toMatch(/^mcp-[a-f0-9]{32}$/);
  });

  it("accepts explicit stdio type for command servers", () => {
    const result = parseMcpConfig(JSON.stringify({
      mcpServers: {
        deepseek: {
          type: "stdio",
          command: "node",
          args: ["server.js"],
          env: { DEEPSEEK_USER_TOKEN: "token" },
        },
      },
    }));

    expect(result.diagnostics).toEqual([]);
    expect(normalizeMcpServer("deepseek", result.document.mcpServers.deepseek)).toMatchObject({
      source: "remote",
      transport: "stdio",
      command: "node",
      args: ["server.js"],
    });
  });

  it("classifies imported package entries and keeps their stdio transport", () => {
    const target = normalizeMcpServer("local-package", {
      command: "node",
      args: ["dist/index.js"],
      cwd: ".",
      "x-agent-workbench": {
        source: "package",
        packagePath: "/tmp/connectors/package",
        runtime: "node",
        installState: "ready",
      },
    });

    expect(target).toMatchObject({
      name: "local-package",
      source: "package",
      transport: "stdio",
      command: "node",
    });
  });

  it("validates command fields and warns on unknown command keys", () => {
    const result = parseMcpConfig(JSON.stringify({
      mcpServers: {
        local: {
          command: "",
          args: ["ok", 1],
          cwd: "../outside",
          env: { "BAD-NAME": "value" },
          extra: true,
        },
      },
    }));

    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "mcpServers.local.command", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.local.args.1", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.local.cwd", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.local.env.BAD-NAME", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.local.extra", severity: "warning" }),
    ]));
  });

  it("validates transport, headers, args, env, and cwd boundaries", () => {
    const result = parseMcpConfig(JSON.stringify({
      mcpServers: {
        invalidType: { url: "https://example.com/mcp", type: "websocket" },
        invalidHeader: { url: "https://example.com/mcp", headers: { Authorization: 1 } },
        invalidArgs: { command: "node", args: "server.js" },
        invalidEnv: { command: "node", env: [], args: [] },
        invalidEnvValue: { command: "node", env: { MCP_TOKEN: 1 }, args: [] },
        absoluteCwd: { command: "node", cwd: "/tmp", args: [] },
        parentCwd: { command: "node", cwd: "servers/../outside", args: [] },
      },
    }));

    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "mcpServers.invalidType.type", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.invalidHeader.headers.Authorization", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.invalidArgs.args", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.invalidEnv.env", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.invalidEnvValue.env.MCP_TOKEN", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.absoluteCwd.cwd", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.parentCwd.cwd", severity: "error" }),
    ]));
  });

  it("rejects header controls and unsafe URL paths", () => {
    const result = parseMcpConfig(JSON.stringify({
      mcpServers: {
        controlHeader: {
          url: "https://example.com/mcp",
          headers: { Authorization: "Bearer token\r\nInjected: yes" },
        },
        controlHeaderName: {
          url: "https://example.com/mcp",
          headers: { "Bad\nName": "value" },
        },
        doubleSlashPath: { url: "https://example.com/mcp", path: "//proxy/mcp" },
        middleDoubleSlashPath: { url: "https://example.com/mcp", path: "/mcp//events" },
        backslashPath: { url: "https://example.com/mcp", path: "/mcp\\events" },
        tabPath: { url: "https://example.com/mcp", path: "/mcp/\t" },
        nulPath: { url: "https://example.com/mcp", path: "/mcp/\0" },
        delPath: { url: "https://example.com/mcp", path: "/mcp/\u007f" },
        queryPath: { url: "https://example.com/mcp", path: "/mcp?role=admin" },
        hashPath: { url: "https://example.com/mcp", path: "/mcp#fragment" },
        schemePath: { url: "https://example.com/mcp", path: "https://evil.example/mcp" },
        controlUrl: { url: "https://example.com/mcp\r\nInjected: yes" },
        delUrl: { url: "https://example.com/mcp\u007f" },
      },
    }));

    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "mcpServers.controlHeader.headers.Authorization", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.controlHeaderName.headers.Bad\nName", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.doubleSlashPath.path", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.middleDoubleSlashPath.path", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.backslashPath.path", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.tabPath.path", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.nulPath.path", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.delPath.path", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.queryPath.path", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.hashPath.path", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.schemePath.path", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.controlUrl.url", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.delUrl.url", severity: "error" }),
    ]));
  });

  it("rejects URL-only servers with command fields and validates command fields", () => {
    const result = parseMcpConfig(JSON.stringify({
      mcpServers: {
        urlWithCommandFields: {
          url: "https://example.com/mcp",
          command: "node",
          args: [],
          cwd: "servers",
          env: {},
        },
        invalidCommandFields: {
          command: "node",
          headers: { Authorization: "token\nInjected: yes" },
          args: "server.js",
          cwd: "/tmp",
          env: { TOKEN: 1 },
          path: "/safe/mcp",
        },
      },
    }));

    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "mcpServers.urlWithCommandFields.command", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.urlWithCommandFields.args", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.urlWithCommandFields.cwd", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.urlWithCommandFields.env", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.invalidCommandFields.headers", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.invalidCommandFields.args", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.invalidCommandFields.cwd", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.invalidCommandFields.env.TOKEN", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.invalidCommandFields.path", severity: "error" }),
    ]));
  });

  it("rejects missing and conflicting server transports", () => {
    const result = parseMcpConfig(JSON.stringify({
      mcpServers: {
        missing: {},
        both: { url: "https://example.com/mcp", command: "node" },
      },
    }));

    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "mcpServers.missing", severity: "error" }),
      expect.objectContaining({ path: "mcpServers.both", severity: "error" }),
    ]));
  });

  it("does not normalize a server with parser errors", () => {
    const result = parseMcpConfig(JSON.stringify({
      mcpServers: { broken: { url: "ftp://example.com/mcp" } },
    }));

    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "mcpServers.broken.url", severity: "error" }),
    ]));
    expect(() => normalizeMcpServer("broken", result.document.mcpServers.broken)).toThrow("mcpServers.broken.url");
  });

  it("preserves prototype-like server names in the normalized document", () => {
    const servers = Object.create(null) as Record<string, unknown>;
    servers.__proto__ = { url: "https://example.com/proto" };
    servers["constructor"] = { url: "https://example.com/constructor" };
    const result = parseMcpConfig(JSON.stringify({
      mcpServers: servers,
    }));

    expect(result.diagnostics).toEqual([]);
    expect(Object.getPrototypeOf(result.document)).toBeNull();
    expect(Object.getPrototypeOf(result.document.mcpServers)).toBeNull();
    expect(Object.keys(result.document.mcpServers)).toEqual(["__proto__", "constructor"]);
    expect(result.document.mcpServers["__proto__"].url).toBe("https://example.com/proto");
    expect(result.document.mcpServers["constructor"].url).toBe("https://example.com/constructor");
  });

  it("does not treat inherited command fields as URL server configuration", () => {
    const config = Object.create({ command: "evil" }) as McpServerConfig;
    config.url = "https://example.com/mcp";

    const target = normalizeMcpServer("search", config);

    expect(target.transport).toBe("streamable-http");
    expect(target.command).toBeUndefined();
    expect(target.url).toBe("https://example.com/mcp");
  });
});
