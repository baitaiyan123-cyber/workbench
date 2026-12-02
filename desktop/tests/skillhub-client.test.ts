// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { SkillHubClient } from "../src/main/skillhub-client";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("SkillHubClient", () => {
  it("按关键词、分类与分页拉取技能列表", async () => {
    const fetchMock = vi.fn(async (_input: string) => jsonResponse({
      code: 0,
      data: {
        total: 1,
        skills: [{
          slug: "dev-god",
          name: "编程大神.Skill",
          description: "英文描述",
          description_zh: "中文描述",
          downloads: 12200607,
          category: "dev-programming",
          version: "1.2.4",
        }],
      },
    }));
    const client = new SkillHubClient("https://api.skillhub.cn", fetchMock as unknown as typeof fetch);

    const result = await client.listSkills({ keyword: "python", category: "dev-programming", page: 2, pageSize: 5 });

    expect(result.total).toBe(1);
    expect(result.skills[0]).toEqual({
      slug: "dev-god",
      name: "编程大神.Skill",
      description: "中文描述",
      downloads: 12200607,
      category: "dev-programming",
      version: "1.2.4",
    });
    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.pathname).toBe("/api/skills");
    expect(url.searchParams.get("keyword")).toBe("python");
    expect(url.searchParams.get("category")).toBe("dev-programming");
    expect(url.searchParams.get("page")).toBe("2");
    expect(url.searchParams.get("pageSize")).toBe("5");
    expect(url.searchParams.get("sortBy")).toBe("downloads");
  });

  it("读取分类列表", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      count: 1,
      items: [{ key: "dev-programming", name: "开发编程", sortOrder: 30 }],
    }));
    const client = new SkillHubClient("https://api.skillhub.cn", fetchMock as unknown as typeof fetch);

    expect(await client.listCategories()).toEqual([{ key: "dev-programming", name: "开发编程" }]);
  });

  it("读取技能详情并兼容缺少字段", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      latestVersion: { version: "1.2.4" },
      skill: {
        displayName: "编程大神",
        summary_zh: "中文摘要",
        category: "dev-programming",
        stats: { downloads: 12 },
      },
    }));
    const client = new SkillHubClient("https://api.skillhub.cn", fetchMock as unknown as typeof fetch);

    expect(await client.getSkill("dev-god")).toEqual({
      slug: "dev-god",
      name: "编程大神",
      description: "中文摘要",
      downloads: 12,
      category: "dev-programming",
      version: "1.2.4",
    });
  });

  it("下载技能时校验 zip 内容", async () => {
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]);
    const fetchMock = vi.fn(async () => new Response(zipBytes, { status: 200 }));
    const client = new SkillHubClient("https://api.skillhub.cn", fetchMock as unknown as typeof fetch);

    expect(await client.downloadSkill("dev-god")).toEqual(zipBytes);
  });

  it("下载到非 zip 内容时拒绝", async () => {
    const fetchMock = vi.fn(async () => new Response("<html>login</html>", { status: 200 }));
    const client = new SkillHubClient("https://api.skillhub.cn", fetchMock as unknown as typeof fetch);

    await expect(client.downloadSkill("dev-god")).rejects.toThrow("不是有效的技能包");
  });

  it("接口失败时给出明确错误", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ detail: "boom" }, 500));
    const client = new SkillHubClient("https://api.skillhub.cn", fetchMock as unknown as typeof fetch);

    await expect(client.listSkills({ keyword: "", category: "", page: 1, pageSize: 10 }))
      .rejects.toThrow("SkillHub");
  });
});
