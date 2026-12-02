import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { PermissionStore, type PermissionMode } from "../src/main/permission-store";

async function createStore() {
  const root = await mkdtemp(join(tmpdir(), "agent-permission-store-"));
  return { root, store: new PermissionStore(join(root, "permissions.json")) };
}

describe("权限设置存储", () => {
  it("默认返回 default", async () => {
    const { store } = await createStore();

    expect(await store.get()).toBe("default");
  });

  it("保存 full 后可读取", async () => {
    const { root, store } = await createStore();

    expect(await store.set("full")).toBe("full");
    expect(await store.get()).toBe("full");
    expect(JSON.parse(await readFile(join(root, "permissions.json"), "utf8"))).toEqual({ mode: "full" });
  });

  it("非法模式回退为 default", async () => {
    const { root, store } = await createStore();
    await writeFile(join(root, "permissions.json"), JSON.stringify({ mode: "root" }), "utf8");

    expect(await store.get()).toBe("default");
    expect(await store.set("root" as PermissionMode)).toBe("default");
  });
});
