import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  buildBwrapArgs,
  buildSeatbeltProfile,
  detectSandboxBackend,
  prepareSandboxExecution,
  runProcess,
  runSandboxedCommand,
  sanitizeCommandEnv,
  truncateOutput,
} from "../src/main/command-sandbox";

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), "agent-workbench-sandbox-"));
}

const cleanup: string[] = [];

afterEach(async () => {
  while (cleanup.length > 0) {
    const target = cleanup.pop();
    if (target) {
      await rm(target, { recursive: true, force: true });
    }
  }
});

describe("沙箱后端检测", () => {
  it("macOS 有 sandbox-exec 时使用 seatbelt", () => {
    expect(detectSandboxBackend("darwin", () => true)).toBe("seatbelt");
  });

  it("macOS 缺少 sandbox-exec 时禁用命令工具", () => {
    expect(detectSandboxBackend("darwin", () => false)).toBe("unavailable");
  });

  it("Linux 有 bwrap 时使用 bubblewrap", () => {
    expect(detectSandboxBackend("linux", () => true)).toBe("bubblewrap");
  });

  it("Linux 缺少 bwrap 时禁用命令工具", () => {
    expect(detectSandboxBackend("linux", () => false)).toBe("unavailable");
  });

  it("Windows 暂不支持", () => {
    expect(detectSandboxBackend("win32", () => true)).toBe("unavailable");
  });
});

describe("Seatbelt profile", () => {
  const options = {
    workspaceRoot: "/Users/dev/workspace",
    tempDir: "/Users/dev/workspace/.agent-workbench/tmp",
    homeDir: "/Users/dev",
    network: true,
  };

  it("默认拒绝并只放行工作区读写与系统运行目录", () => {
    const profile = buildSeatbeltProfile(options);

    expect(profile).toContain("(deny default)");
    expect(profile).toContain('(allow file-read*');
    expect(profile).toContain('(subpath "/Users/dev/workspace")');
    expect(profile).toContain('(allow file-write*');
    expect(profile).toContain('(subpath "/usr/bin")');
    expect(profile).toContain('(subpath "/System")');
  });

  it("允许网络访问", () => {
    expect(buildSeatbeltProfile(options)).toContain("(allow network*)");
  });

  it("关闭网络时显式拒绝网络", () => {
    expect(buildSeatbeltProfile({ ...options, network: false })).toContain("(deny network*)");
  });

  it("显式拒绝敏感目录读取且不为其放行", () => {
    const profile = buildSeatbeltProfile(options);

    for (const sensitive of [".ssh", ".aws", ".gnupg", ".config/gh", "Library/Keychains"]) {
      expect(profile).toContain(`(deny file-read* (subpath "/Users/dev/${sensitive}"))`);
    }
    expect(profile).not.toMatch(/allow file-read\*[^)]*\.ssh/s);
  });

  it("工作区位于 HOME 内时在拒绝 HOME 之后重新放行工作区", () => {
    const profile = buildSeatbeltProfile(options);
    const lines = profile.split("\n");
    const homeDenyIndex = lines.findIndex((line) =>
      line.includes('(deny file-read') && line.includes('(subpath "/Users/dev")'),
    );
    expect(homeDenyIndex).toBeGreaterThanOrEqual(0);

    const allowsWorkspaceAfterDeny = lines
      .slice(homeDenyIndex + 1)
      .some(
        (line) =>
          line.includes("(allow file-read*") &&
          line.includes('(subpath "/Users/dev/workspace")'),
      );
    expect(allowsWorkspaceAfterDeny).toBe(true);

    const allowsWorkspaceDataAfterDeny = lines
      .slice(homeDenyIndex + 1)
      .some(
        (line) =>
          line.includes("(allow file-read-data") &&
          line.includes('(subpath "/Users/dev/workspace")'),
      );
    expect(allowsWorkspaceDataAfterDeny).toBe(true);
  });

  it("转义路径中的引号与反斜杠", () => {
    const profile = buildSeatbeltProfile({
      ...options,
      workspaceRoot: '/tmp/weird"path\\workspace',
    });

    expect(profile).toContain('(subpath "/tmp/weird\\"path\\\\workspace")');
  });
});

describe("bubblewrap 参数", () => {
  const args = buildBwrapArgs({
    workspaceRoot: "/home/dev/workspace",
    homeDir: "/home/dev",
    tempDir: "/home/dev/workspace/.agent-workbench/tmp",
    cwd: "/home/dev/workspace/src",
    network: true,
  });

  it("随父进程退出并隔离 pid/网络命名空间策略", () => {
    expect(args).toContain("--die-with-parent");
    expect(args).toContain("--unshare-pid");
    expect(args).not.toContain("--unshare-net");
  });

  it("根文件系统只读，工作区可写", () => {
    const rootIndex = args.indexOf("/", args.indexOf("--ro-bind"));
    expect(args.slice(rootIndex - 1, rootIndex + 2)).toEqual(["--ro-bind", "/", "/"]);
    expect(args).toContain("--bind");
    expect(args[args.indexOf("--bind") + 1]).toBe("/home/dev/workspace");
  });

  it("遮蔽敏感目录并使用干净临时目录", () => {
    for (const sensitive of [".ssh", ".aws", ".gnupg", ".config/gh"]) {
      expect(args).toContain(`/home/dev/${sensitive}`);
    }
    expect(args).toContain("--tmpfs");
    expect(args).toContain("--chdir");
    expect(args[args.indexOf("--chdir") + 1]).toBe("/home/dev/workspace/src");
  });
});

describe("命令环境清洗", () => {
  it("剥离密钥与 SSH agent，保留最小白名单", () => {
    const previous = { ...process.env };
    process.env.OPENAI_API_KEY = "sk-secret";
    process.env.SSH_AUTH_SOCK = "/tmp/ssh.sock";
    process.env.AWS_SECRET_ACCESS_KEY = "aws-secret";
    process.env.SOME_OTHER = "value";

    try {
      const env = sanitizeCommandEnv("/tmp/workspace", "/tmp/workspace/.agent-workbench/tmp");

      expect(env.OPENAI_API_KEY).toBeUndefined();
      expect(env.SSH_AUTH_SOCK).toBeUndefined();
      expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
      expect(env.SOME_OTHER).toBeUndefined();
      expect(env.HOME).toBe(previous.HOME);
      expect(env.PATH).toContain("/usr/bin");
      expect(env.LANG).toBeTruthy();
    } finally {
      process.env = previous;
    }
  });

  it("把临时目录与缓存重定向到工作区内", () => {
    const env = sanitizeCommandEnv("/tmp/workspace", "/tmp/workspace/.agent-workbench/tmp");

    expect(env.TMPDIR).toBe("/tmp/workspace/.agent-workbench/tmp");
    expect(env.XDG_CACHE_HOME).toBe("/tmp/workspace/.agent-workbench/cache");
    expect(env.npm_config_cache).toBe("/tmp/workspace/.agent-workbench/cache/npm");
    expect(env.PIP_CACHE_DIR).toBe("/tmp/workspace/.agent-workbench/cache/pip");
  });
});

describe("输出截断", () => {
  it("未超过上限时原样返回", () => {
    expect(truncateOutput("hello", 10)).toEqual({ text: "hello", truncated: false });
  });

  it("超过上限时截断并标记", () => {
    const result = truncateOutput("a".repeat(100), 20);

    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(20);
    expect(result.text).toContain("截断");
  });
});

describe("进程执行", () => {
  it("捕获 stdout、stderr 与退出码", async () => {
    const result = await runProcess("/bin/sh", ["-c", "echo out; echo err 1>&2; exit 3"]);

    expect(result.stdout).toBe("out\n");
    expect(result.stderr).toBe("err\n");
    expect(result.exitCode).toBe(3);
    expect(result.timedOut).toBe(false);
  });

  it("超时杀死进程并标记 timedOut", async () => {
    const startedAt = Date.now();
    const result = await runProcess("/bin/sh", ["-c", "sleep 5"], { timeoutMs: 300 });

    expect(result.timedOut).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(3000);
  });

  it("取消信号杀死进程并标记 cancelled", async () => {
    const controller = new AbortController();
    const pending = runProcess("/bin/sh", ["-c", "sleep 5"], {
      timeoutMs: 5000,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 50);

    const result = await pending;

    expect(result.cancelled).toBe(true);
    expect(result.exitCode).not.toBe(0);
  });
});

describe("沙箱命令执行", () => {
  it("沙箱不可用时拒绝执行而不是裸跑", async () => {
    await expect(
      runSandboxedCommand({
        backend: "unavailable",
        workspaceRoot: "/tmp",
        command: "echo hi",
        timeoutMs: 1000,
      }),
    ).rejects.toMatchObject({ code: "SANDBOX_UNAVAILABLE" });
  });

  it("拒绝对工作区外的 cwd", async () => {
    const root = await tempRoot();
    cleanup.push(root);

    await expect(
      runSandboxedCommand({
        backend: "unavailable",
        workspaceRoot: root,
        cwd: "../outside",
        command: "pwd",
        timeoutMs: 1000,
      }),
    ).rejects.toMatchObject({ code: "INVALID_CWD" });
  });

  it.runIf(detectSandboxBackend(process.platform) === "seatbelt")(
    "Seatbelt 中执行 echo 成功",
    async () => {
      const root = await tempRoot();
      cleanup.push(root);

      const result = await runSandboxedCommand({
        backend: "seatbelt",
        workspaceRoot: root,
        command: "echo hello",
        timeoutMs: 5000,
      });

      expect(result.stdout).toBe("hello\n");
      expect(result.exitCode).toBe(0);
      expect(result.sandbox).toBe("seatbelt");
      expect(result.errorCode).toBeUndefined();
    },
  );

  it.runIf(detectSandboxBackend(process.platform) === "seatbelt")(
    "工作区位于 HOME 内时可解析目录并删除文件",
    async () => {
      const fakeHome = await tempRoot();
      cleanup.push(fakeHome);
      const root = join(fakeHome, "workspace");
      await mkdir(root, { recursive: true });
      await writeFile(join(root, "style.css"), "body{}", "utf8");

      const result = await runSandboxedCommand({
        backend: "seatbelt",
        workspaceRoot: root,
        homeDir: fakeHome,
        command: "pwd && rm style.css && echo kept > note.txt && ls",
        timeoutMs: 5000,
      });

      expect(result.stderr).not.toContain("Operation not permitted");
      expect(result.exitCode).toBe(0);
      expect(existsSync(join(root, "style.css"))).toBe(false);
      expect(await readFile(join(root, "note.txt"), "utf8")).toBe("kept\n");
    },
  );

  it.runIf(detectSandboxBackend(process.platform) === "seatbelt")(
    "工作区位于 HOME 内时仍拒绝读取 HOME 中的其他文件",
    async () => {
      const fakeHome = await tempRoot();
      cleanup.push(fakeHome);
      const root = join(fakeHome, "workspace");
      await mkdir(root, { recursive: true });
      const secret = join(fakeHome, "notes.txt");
      await writeFile(secret, "top-secret", "utf8");

      const result = await runSandboxedCommand({
        backend: "seatbelt",
        workspaceRoot: root,
        homeDir: fakeHome,
        command: `cat ${secret}`,
        timeoutMs: 5000,
      });

      expect(result.exitCode).not.toBe(0);
      expect(result.stdout).not.toContain("top-secret");
    },
  );

  it.runIf(detectSandboxBackend(process.platform) === "seatbelt")(
    "Seatbelt 拒绝读取 HOME 中的敏感目录",
    async () => {
      const root = await tempRoot();
      const fakeHome = await tempRoot();
      cleanup.push(root, fakeHome);
      await mkdir(join(fakeHome, ".ssh"), { recursive: true });
      const secret = join(fakeHome, ".ssh", "id_rsa");
      await writeFile(secret, "top-secret", "utf8");

      const result = await runSandboxedCommand({
        backend: "seatbelt",
        workspaceRoot: root,
        homeDir: fakeHome,
        command: `cat ${secret}`,
        timeoutMs: 5000,
      });

      expect(result.exitCode).not.toBe(0);
      expect(result.stdout).not.toContain("top-secret");
    },
  );

  it.runIf(detectSandboxBackend(process.platform) === "seatbelt")(
    "Seatbelt 拒绝写入工作区外的路径",
    async () => {
      const root = await tempRoot();
      const outside = await tempRoot();
      cleanup.push(root, outside);
      const target = join(outside, "escape.txt");

      const result = await runSandboxedCommand({
        backend: "seatbelt",
        workspaceRoot: root,
        command: `echo escaped > ${target}`,
        timeoutMs: 5000,
      });

      expect(result.exitCode).not.toBe(0);
      expect(existsSync(target)).toBe(false);
    },
  );
});

describe("Seatbelt 执行封装", () => {
  it.runIf(detectSandboxBackend(process.platform) === "seatbelt")(
    "profile 写入临时文件并在清理时删除",
    async () => {
      const root = await tempRoot();
      cleanup.push(root);

      const execution = await prepareSandboxExecution({
        backend: "seatbelt",
        workspaceRoot: root,
        homeDir: homedir(),
        command: "echo hi",
      });
      const profileIndex = execution.args.indexOf("-f");

      expect(execution.file).toBe("/usr/bin/sandbox-exec");
      expect(profileIndex).toBe(0);
      const profile = await readFile(execution.args[profileIndex + 1], "utf8");
      expect(profile).toContain("(deny default)");
      expect(execution.args.slice(-3)).toEqual(["/bin/sh", "-c", "echo hi"]);

      await execution.cleanup();
      expect(existsSync(execution.args[profileIndex + 1])).toBe(false);
    },
  );
});
