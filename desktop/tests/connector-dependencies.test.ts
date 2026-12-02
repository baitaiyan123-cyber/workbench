// @vitest-environment node
import { mkdir, writeFile } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ensureConnectorDependencies, inferConnectorInstallPlan } from "../src/main/connector-dependencies";
import type { ConnectorCommandRunner } from "../src/main/connector-dependencies";

let root: string;
const pythonCommand = process.platform === "win32" ? "python" : "python3";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "connector-dependencies-"));
});

describe("connector dependencies", () => {
  it("infers the platform Python command for requirements", async () => {
    await writeFile(join(root, "requirements.txt"), "fastmcp\n");

    await expect(inferConnectorInstallPlan(root)).resolves.toEqual({ command: pythonCommand, args: ["-m", "pip", "install", "-r", "requirements.txt"] });
  });

  it("infers npm ci for a package-lock project", async () => {
    await writeFile(join(root, "package.json"), "{}");
    await writeFile(join(root, "package-lock.json"), "{}");

    await expect(inferConnectorInstallPlan(root)).resolves.toEqual({ command: "npm", args: ["ci"] });
  });

  it("runs the inferred install command when node_modules is absent", async () => {
    await writeFile(join(root, "package.json"), "{}");
    await writeFile(join(root, "package-lock.json"), "{}");
    const run = vi.fn(async () => ({ code: 0, output: "added packages" }));

    await ensureConnectorDependencies(root, { command: "npm", args: ["ci"] }, run);

    expect(run).toHaveBeenCalledWith("npm", ["ci"], root);
  });

  it("falls back from the legacy python command on non-Windows platforms", async () => {
    await writeFile(join(root, "requirements.txt"), "fastmcp\n");
    const run = vi.fn<ConnectorCommandRunner>(async () => ({ code: 0, output: "installed" }));

    await ensureConnectorDependencies(root, { command: "python", args: ["-m", "pip", "install", "-r", "requirements.txt"] }, run);

    expect(run.mock.calls[0]).toEqual([process.platform === "win32" ? "python" : "python3", ["-m", "venv", ".mcp-venv"], root]);
    expect(run.mock.calls[1]?.[0]).toMatch(/\.mcp-venv[\\/]bin[\\/]python|\.mcp-venv[\\/]Scripts[\\/]python\.exe/);
    expect(run.mock.calls[1]?.[1]).toEqual(["-m", "pip", "install", "-r", "requirements.txt"]);
  });

  it("skips npm installation when node_modules already exists", async () => {
    await mkdir(join(root, "node_modules"));
    const run = vi.fn(async () => ({ code: 0, output: "" }));

    await ensureConnectorDependencies(root, { command: "npm", args: ["ci"] }, run);

    expect(run).not.toHaveBeenCalled();
  });
});
