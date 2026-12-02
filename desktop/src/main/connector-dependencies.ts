import { access } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";

export type ConnectorInstallPlan = { command: string; args: string[] };
export type ConnectorCommandRunner = (command: string, args: string[], cwd: string) => Promise<{ code: number; output: string }>;

const PYTHON_COMMAND = process.platform === "win32" ? "python" : "python3";
const PYTHON_ENV_DIR = ".mcp-venv";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export function pythonEnvironmentExecutable(packagePath: string): string {
  return join(packagePath, PYTHON_ENV_DIR, process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
}

export async function resolveConnectorPythonCommand(packagePath: string, runtime: string, command: string): Promise<string> {
  if (runtime !== "python" || (command !== "python" && command !== "python3")) return command;
  const executable = pythonEnvironmentExecutable(packagePath);
  return await exists(executable) ? executable : command;
}

export async function inferConnectorInstallPlan(packagePath: string): Promise<ConnectorInstallPlan | null> {
  if (await exists(join(packagePath, "package-lock.json"))) return { command: "npm", args: ["ci"] };
  if (await exists(join(packagePath, "package.json"))) return { command: "npm", args: ["install"] };
  if (await exists(join(packagePath, "requirements.txt"))) return { command: PYTHON_COMMAND, args: ["-m", "pip", "install", "-r", "requirements.txt"] };
  return null;
}

const runConnectorCommand: ConnectorCommandRunner = (command, args, cwd) => new Promise((resolve, reject) => {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, npm_config_audit: "false", npm_config_fund: "false" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const output: string[] = [];
  const append = (chunk: Buffer) => {
    output.push(chunk.toString());
    const combined = output.join("");
    if (combined.length > 12_000) output.splice(0, output.length, combined.slice(-12_000));
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  child.once("error", reject);
  child.once("close", (code) => resolve({ code: code ?? 1, output: output.join("") }));
});

export async function ensureConnectorDependencies(
  packagePath: string,
  plan: ConnectorInstallPlan | null,
  runner: ConnectorCommandRunner = runConnectorCommand,
): Promise<void> {
  if (!plan) return;
  if (plan.command === "npm" && await exists(join(packagePath, "node_modules"))) return;
  const isPythonInstall = (plan.command === "python" || plan.command === "python3")
    && plan.args[0] === "-m"
    && plan.args[1] === "pip";
  if (isPythonInstall) {
    const executable = pythonEnvironmentExecutable(packagePath);
    if (!await exists(executable)) {
      const bootstrap = await runner(process.platform === "win32" ? "python" : "python3", ["-m", "venv", PYTHON_ENV_DIR], packagePath);
      if (bootstrap.code !== 0) {
        const detail = bootstrap.output.trim().slice(-2_000);
        throw new Error(`Python 虚拟环境创建失败（退出码 ${bootstrap.code}）${detail ? `：${detail}` : ""}`);
      }
    }
    const result = await runner(executable, plan.args, packagePath);
    if (result.code !== 0) {
      const detail = result.output.trim().slice(-2_000);
      throw new Error(`依赖安装失败（退出码 ${result.code}）${detail ? `：${detail}` : ""}`);
    }
    return;
  }
  const command = process.platform !== "win32" && plan.command === "python" ? "python3" : plan.command;
  const result = await runner(command, plan.args, packagePath);
  if (result.code !== 0) {
    const detail = result.output.trim().slice(-2_000);
    throw new Error(`依赖安装失败（退出码 ${result.code}）${detail ? `：${detail}` : ""}`);
  }
}
