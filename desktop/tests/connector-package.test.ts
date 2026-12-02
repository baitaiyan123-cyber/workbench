// @vitest-environment node
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { analyzeConnectorPackage, extractConnectorZip, normalizePackageCandidate } from "../src/main/connector-package";

let root: string;
const pythonCommand = process.platform === "win32" ? "python" : "python3";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "connector-package-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function makeZip(entries: Record<string, string>): Uint8Array {
  return zipSync(Object.fromEntries(Object.entries(entries).map(([path, content]) => [path, strToU8(content)])));
}

describe("connector package analysis", () => {
  it("rejects non-zip and unsafe paths", () => {
    expect(() => analyzeConnectorPackage(strToU8("not zip"))).toThrow("zip");
    expect(() => analyzeConnectorPackage(makeZip({ "../escape": "bad" }))).toThrow("非法路径");
    expect(() => analyzeConnectorPackage(makeZip({ "/absolute": "bad" }))).toThrow("非法路径");
    expect(() => analyzeConnectorPackage(makeZip({ "C:\\escape": "bad" }))).toThrow("非法路径");
  });

  it("accepts normal repositories with more than the old 500-file limit", () => {
    const manyFiles = Object.fromEntries(Array.from({ length: 501 }, (_, index) => [`file-${index}.txt`, "x"]));
    expect(() => analyzeConnectorPackage(makeZip(manyFiles))).not.toThrow();
  });

  it("allows packages with many files while retaining the expanded size limit", () => {
    const manyFiles = Object.fromEntries(Array.from({ length: 5001 }, (_, index) => [`file-${index}.txt`, "x"]));
    expect(() => analyzeConnectorPackage(makeZip(manyFiles))).not.toThrow();

    const largeFile = makeZip({ "large.txt": "x".repeat(200 * 1024 * 1024 + 1) });
    expect(() => analyzeConnectorPackage(largeFile)).toThrow("最多 200MB");
  });

  it("extracts a package and removes a single wrapper directory", async () => {
    const bytes = makeZip({ "mcp-server/package.json": "{}", "mcp-server/dist/index.js": "console.log(1)" });
    await extractConnectorZip(bytes, root);

    expect(await readFile(join(root, "package.json"), "utf8")).toBe("{}");
    expect(await readFile(join(root, "dist/index.js"), "utf8")).toContain("console.log");
  });

  it("ignores bundled virtual environments and generated dependency directories", async () => {
    const bytes = makeZip({
      "lanhu-mcp/requirements.txt": "fastmcp\n",
      "lanhu-mcp/run-stdio.sh": "#!/bin/sh\npython server.py\n",
      "lanhu-mcp/server.py": "print('mcp')\n",
      "lanhu-mcp/.venv/lib/python3.12/site-packages/large.py": "should not be imported",
      "lanhu-mcp/node_modules/example/index.js": "should not be imported",
      "lanhu-mcp/.git/objects/pack/pack": "should not be imported",
      "lanhu-mcp/__pycache__/server.cpython-312.pyc": "should not be imported",
      "lanhu-mcp/.env": "LANHU_COOKIE=do-not-import",
    });
    await extractConnectorZip(bytes, root);

    expect(await readFile(join(root, "requirements.txt"), "utf8")).toContain("fastmcp");
    await expect(readFile(join(root, ".venv/lib/python3.12/site-packages/large.py"), "utf8")).rejects.toThrow();
    await expect(readFile(join(root, "node_modules/example/index.js"), "utf8")).rejects.toThrow();
    await expect(readFile(join(root, ".env"), "utf8")).rejects.toThrow();
  });

  it("recognizes node stdio and environment secrets without executing commands", () => {
    const result = analyzeConnectorPackage(makeZip({
      "package.json": JSON.stringify({ scripts: { start: "node dist/index.js" }, main: "dist/index.js" }),
      "dist/index.js": "process.env.DEEPSEEK_API_KEY;",
      ".env.example": "DEEPSEEK_API_KEY=\nSERVER_PORT=3100\nSESSION_TOKEN=demo",
    }));

    expect(result.runtime).toBe("node");
    expect(result.candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({ transport: "stdio", command: "npm", args: ["run", "start"] }),
      expect.objectContaining({ transport: "streamable-http", portEnv: "SERVER_PORT", path: "/mcp" }),
    ]));
    expect(result.env).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "DEEPSEEK_API_KEY", required: true, secret: true }),
      expect.objectContaining({ name: "SERVER_PORT", required: false, secret: false, defaultValue: "3100" }),
      expect.objectContaining({ name: "SESSION_TOKEN", required: false, secret: true }),
    ]));
  });

  it("infers a selectable transport variable for dual-mode Python MCP servers", () => {
    const result = analyzeConnectorPackage(makeZip({
      "server.py": "mode = os.getenv('MCP_TRANSPORT', 'http')\nif mode == 'stdio': mcp.run(transport=\"stdio\")\nelse: mcp.run(transport=\"http\")",
      "requirements.txt": "fastmcp\n",
    }));

    expect(result.env).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "MCP_TRANSPORT", source: "inferred", defaultValue: "http" }),
    ]));
  });

  it("treats credential placeholders in env examples as required", () => {
    const result = analyzeConnectorPackage(makeZip({
      "package.json": JSON.stringify({ main: "dist/index.js" }),
      "dist/index.js": "console.log('mcp')",
      ".env.example": "DEEPSEEK_API_KEY=sk-your-api-key-here\nDEEPSEEK_BASE_URL=https://api.deepseek.com",
    }));

    expect(result.env).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "DEEPSEEK_API_KEY", required: true, secret: true }),
      expect.objectContaining({ name: "DEEPSEEK_BASE_URL", required: false, secret: false, defaultValue: "https://api.deepseek.com" }),
    ]));
  });

  it("recognizes commented environment variables and removes duplicates", () => {
    const result = analyzeConnectorPackage(makeZip({
      ".env.example": "# DEEPSEEK_USER_TOKEN=token\nDEEPSEEK_API_KEY=\n# DEEPSEEK_API_KEY=duplicate",
      "package.json": JSON.stringify({ scripts: { start: "node index.js" } }),
    }));

    expect(result.env.map((item) => item.name)).toEqual(["DEEPSEEK_USER_TOKEN", "DEEPSEEK_API_KEY"]);
  });

  it("keeps the comment description for discovered environment variables", () => {
    const result = analyzeConnectorPackage(makeZip({
      ".env.example": "# Web User Token for chat.deepseek.com\n# DEEPSEEK_USER_TOKEN=\n",
    }));

    expect(result.env[0]).toMatchObject({
      name: "DEEPSEEK_USER_TOKEN",
      description: "Web User Token for chat.deepseek.com",
    });
  });

  it("recognizes python stdio scripts and install commands", () => {
    const result = analyzeConnectorPackage(makeZip({
      "pyproject.toml": "[project]\nname = 'demo'\n",
      "requirements.txt": "fastmcp\n",
      "run-stdio.sh": "#!/bin/sh\npython server.py",
      "server.py": "print('mcp')",
    }));

    expect(result.runtime).toBe("python");
    expect(result.install).toEqual({ command: pythonCommand, args: ["-m", "pip", "install", "-r", "requirements.txt"] });
    expect(result.candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({ transport: "stdio", command: "sh", args: ["run-stdio.sh"], confidence: "high" }),
      expect.objectContaining({ transport: "stdio", command: pythonCommand, args: ["server.py"] }),
    ]));
  });

  it("returns a reviewable low-confidence candidate when no entry is found", () => {
    const result = analyzeConnectorPackage(makeZip({ "README.md": "Run the MCP server manually." }));

    expect(result.candidates.length).toBeGreaterThan(0);
    expect(result.candidates[0].confidence).toBe("low");
  });

  it("normalizes editable candidates and rejects unsafe runtime paths", () => {
    expect(normalizePackageCandidate({ transport: "stdio", command: " python ", args: ["server.py"], cwd: ".", confidence: "low", reason: "manual" })).toMatchObject({
      transport: "stdio",
      command: "python",
      args: ["server.py"],
      cwd: ".",
    });
    expect(() => normalizePackageCandidate({ transport: "stdio", command: "node", args: [], cwd: "../outside", confidence: "low", reason: "manual" })).toThrow("工作目录");
    expect(() => normalizePackageCandidate({ transport: "streamable-http", command: "node", args: [], cwd: ".", confidence: "low", reason: "manual" })).toThrow("端口变量");
    expect(() => normalizePackageCandidate({ transport: "streamable-http", command: "node", args: [], cwd: ".", portEnv: "BAD-NAME", path: "mcp", confidence: "low", reason: "manual" })).toThrow("端口变量");
  });

  it("prefers an optional connector descriptor over heuristic startup detection", () => {
    const result = analyzeConnectorPackage(makeZip({
      "package.json": JSON.stringify({ scripts: { start: "node index.js" } }),
      "connector.json": JSON.stringify({
        runtime: "python",
        start: { transport: "stdio", command: "python", args: ["server.py"], cwd: "." },
        install: { command: "python", args: ["-m", "pip", "install", "-r", "requirements.txt"] },
        env: [{ name: "DEEPSEEK_USER_TOKEN", required: false, secret: true, description: "网页版令牌" }],
      }),
    }));

    expect(result.runtime).toBe("python");
    expect(result.candidates[0]).toMatchObject({ command: "python", args: ["server.py"], confidence: "high" });
    expect(result.candidates[0].reason).toContain("connector.json");
    expect(result.install).toEqual({ command: "python", args: ["-m", "pip", "install", "-r", "requirements.txt"] });
    expect(result.env).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "DEEPSEEK_USER_TOKEN", description: "网页版令牌", source: "descriptor" }),
    ]));
  });
});
