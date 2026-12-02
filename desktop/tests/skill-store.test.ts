// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SkillSelectionStore, SkillStore, readSkillMarkdownFromZip } from "../src/main/skill-store";

const SKILL_MARKDOWN = `---
name: dev-god
description: "编程大神：接管复杂项目。"
metadata:
  displayName: "编程大神"
  version: "1.2.4"
---

# 编程大神

先读项目约定，再改代码。
`;

let root: string;
let store: SkillStore;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "skills-"));
  store = new SkillStore(root);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function makeZip(entries: Record<string, string>): Uint8Array {
  return zipSync(Object.fromEntries(Object.entries(entries).map(([path, content]) => [path, strToU8(content)])));
}

describe("SkillStore", () => {
  it("安装 zip 后解析 frontmatter 并写入技能目录", async () => {
    await store.installZip(
      "dev-god",
      makeZip({
        "SKILL.md": SKILL_MARKDOWN,
        "references/debug.md": "调试参考",
      }),
      { name: "接口名称", description: "接口描述", version: "1.0.0" },
    );

    const skills = await store.list();

    expect(skills).toHaveLength(1);
    expect(skills[0]).toMatchObject({
      slug: "dev-god",
      name: "编程大神",
      description: "编程大神：接管复杂项目。",
      version: "1.2.4",
      source: "skillhub",
      enabled: true,
    });
    expect(await store.readContent("dev-god")).toContain("先读项目约定");
    expect(await readFile(join(root, "dev-god", "references", "debug.md"), "utf8")).toBe("调试参考");
  });

  it("zip 内技能位于单层目录时自动剥离前缀", async () => {
    await store.installZip(
      "nested",
      makeZip({
        "package/SKILL.md": SKILL_MARKDOWN,
        "package/references/a.md": "a",
      }),
      { name: "nested", description: "d", version: "1" },
    );

    expect(await store.readContent("nested")).toContain("# 编程大神");
    expect(await readFile(join(root, "nested", "references", "a.md"), "utf8")).toBe("a");
  });

  it("拒绝包含路径穿越的 zip", async () => {
    await expect(
      store.installZip(
        "evil",
        makeZip({
          "SKILL.md": SKILL_MARKDOWN,
          "../escape.txt": "bad",
        }),
      ),
    ).rejects.toThrow("非法路径");
    await expect(readFile(join(root, "..", "escape.txt"), "utf8")).rejects.toThrow();
    expect(await store.list()).toHaveLength(0);
  });

  it("拒绝缺少 SKILL.md 或重复安装的 zip", async () => {
    await expect(store.installZip("empty", makeZip({ "readme.md": "x" }))).rejects.toThrow("缺少 SKILL.md");

    await store.installZip("dev-god", makeZip({ "SKILL.md": SKILL_MARKDOWN }));
    await expect(store.installZip("dev-god", makeZip({ "SKILL.md": SKILL_MARKDOWN }))).rejects.toThrow("已安装");
  });

  it("支持启用、停用与卸载", async () => {
    await store.installZip("dev-god", makeZip({ "SKILL.md": SKILL_MARKDOWN }));

    await store.setEnabled("dev-god", false);
    expect((await store.list())[0].enabled).toBe(false);

    await store.setEnabled("dev-god", true);
    expect((await store.list())[0].enabled).toBe(true);

    await store.uninstall("dev-god");
    expect(await store.list()).toEqual([]);
    await expect(readFile(join(root, "dev-god", "SKILL.md"), "utf8")).rejects.toThrow();
  });

  it("从本地目录导入自定义技能", async () => {
    const source = join(root, "..", `custom-${Date.now()}`);
    await mkdir(join(source, "references"), { recursive: true });
    await writeFile(join(source, "SKILL.md"), SKILL_MARKDOWN);
    await writeFile(join(source, "references", "b.md"), "b");

    try {
      const record = await store.importDirectory(source, "My Custom Skill");

      expect(record.slug).toBe("my-custom-skill");
      expect(record.source).toBe("local");
      expect(record.name).toBe("编程大神");
      expect(await store.readContent(record.slug)).toContain("先读项目约定");
    } finally {
      await rm(source, { recursive: true, force: true });
    }
  });

  it("拒绝非法 slug 读取技能内容", async () => {
    await expect(store.readContent("../evil")).rejects.toThrow("非法技能标识");
  });

  it("从本地 zip 导入技能并按 frontmatter 生成标识", async () => {
    const record = await store.importZip(makeZip({
      "SKILL.md": SKILL_MARKDOWN,
      "references/x.md": "x",
    }));

    expect(record.slug).toBe("dev-god");
    expect(record.source).toBe("local");
    expect(await store.readContent("dev-god")).toContain("先读项目约定");
  });

  it("从 zip 读取 SKILL.md 内容而不落地安装", async () => {
    const content = readSkillMarkdownFromZip(makeZip({
      "package/SKILL.md": SKILL_MARKDOWN,
      "package/references/a.md": "a",
    }));

    expect(content).toContain("# 编程大神");
    expect(await store.list()).toEqual([]);
  });
});

describe("SkillSelectionStore", () => {
  it("按会话保存多个技能并在卸载技能时清理", async () => {
    const file = join(root, "selections.json");
    const selections = new SkillSelectionStore(file);
    const conversationId = "11111111-1111-4111-8111-111111111111";

    await selections.set(conversationId, ["dev-god", "pdf-tools"]);
    expect(await selections.get(conversationId)).toEqual(["dev-god", "pdf-tools"]);

    await selections.removeSkill("pdf-tools");
    expect(await selections.get(conversationId)).toEqual(["dev-god"]);

    await selections.set(conversationId, []);
    expect(await selections.get(conversationId)).toEqual([]);
  });

  it("兼容旧的单技能存储格式", async () => {
    const file = join(root, "legacy-selections.json");
    const conversationId = "11111111-1111-4111-8111-111111111111";
    await writeFile(file, JSON.stringify({ [conversationId]: "legacy-skill" }));
    const selections = new SkillSelectionStore(file);

    expect(await selections.get(conversationId)).toEqual(["legacy-skill"]);
  });
});
