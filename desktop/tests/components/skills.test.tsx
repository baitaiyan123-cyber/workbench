import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { MarketSkillView, ModelView, SkillView } from "../../src/renderer/types";
import { renderApp } from "../helpers/render-app";

const model: ModelView = {
  id: "model-1",
  name: "GPT",
  provider: "openai",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4o",
  contextWindowTokens: 300_000,
};

const installedSkills: SkillView[] = [
  {
    slug: "pdf-tools",
    name: "PDF 工具",
    description: "处理 PDF 文件",
    version: "1.0.0",
    source: "skillhub",
    enabled: true,
    installedAt: "2026-11-20T00:00:00Z",
  },
  {
    slug: "legacy-skill",
    name: "旧技能",
    description: "已经关闭的技能",
    version: null,
    source: "local",
    enabled: false,
    installedAt: "2026-11-19T00:00:00Z",
  },
];

const marketSkills: MarketSkillView[] = [
  { slug: "pdf-tools", name: "PDF 工具", description: "处理 PDF 文件", downloads: 1200, category: "办公效率", version: "1.0.0" },
  { slug: "code-review", name: "代码审查", description: "逐行审查代码", downloads: 800, category: "开发编程", version: null },
];

function skillsReady(overrides: Record<string, unknown> = {}) {
  return {
    getAuthState: vi.fn(async () => ({ authenticated: true })),
    listModels: vi.fn(async () => ({ activeModelId: model.id, models: [model] })),
    listInstalledSkills: vi.fn(async () => installedSkills),
    listMarketSkills: vi.fn(async () => ({ skills: marketSkills, total: marketSkills.length })),
    ...overrides,
  };
}

async function openSkillManager() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "技能管理" }));
  return user;
}

describe("技能管理", () => {
  it("侧栏入口打开技能看板并加载市场技能，可返回聊天", async () => {
    const { api } = renderApp(skillsReady());
    const user = await openSkillManager();

    expect(await screen.findByRole("heading", { name: "技能管理" })).toBeInTheDocument();
    await waitFor(() => expect(api.listMarketSkills).toHaveBeenCalled());
    expect(await screen.findByText("代码审查")).toBeInTheDocument();
    expect(screen.queryByText("准备好开始聊天")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "返回聊天" }));

    expect(await screen.findByText("准备好开始聊天")).toBeInTheDocument();
  });

  it("加载市场数据时展示加载状态", async () => {
    const listMarketSkills = vi.fn(() => new Promise<never>(() => undefined));
    renderApp(skillsReady({ listMarketSkills }));
    await openSkillManager();

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("正在加载技能市场");
    expect(screen.queryByText("没有找到匹配的技能")).not.toBeInTheDocument();
  });

  it("市场列表滚动到底部时加载下一页", async () => {
    const first = marketSkills[0];
    const second: MarketSkillView = { slug: "writer", name: "写作助手", description: "撰写文案", downloads: 10, category: "内容创作", version: null };
    const listMarketSkills = vi.fn()
      .mockResolvedValueOnce({ skills: [first], total: 2 })
      .mockResolvedValueOnce({ skills: [second], total: 2 });
    const { api, container } = renderApp(skillsReady({ listMarketSkills }));
    await openSkillManager();

    expect(await screen.findByText("PDF 工具")).toBeInTheDocument();

    fireEvent.scroll(container.querySelector(".skill-manager-body") as Element);

    await waitFor(() => expect(api.listMarketSkills).toHaveBeenCalledTimes(2));
    expect(api.listMarketSkills).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, pageSize: 24 }));
    expect(await screen.findByText("写作助手")).toBeInTheDocument();
  });

  it("通过分类下拉菜单筛选技能市场", async () => {
    const { api } = renderApp(skillsReady({
      listSkillCategories: vi.fn(async () => [{ key: "office", name: "办公效率" }]),
    }));
    const user = await openSkillManager();

    await screen.findByText("代码审查");
    expect(screen.getByRole("button", { name: "技能分类" })).toHaveTextContent("全部分类");

    await user.click(screen.getByRole("button", { name: "技能分类" }));
    await screen.findByRole("option", { name: "全部分类" });
    await user.click(screen.getByRole("option", { name: "办公效率" }));

    await waitFor(() => expect(api.listMarketSkills).toHaveBeenLastCalledWith(
      expect.objectContaining({ category: "office", page: 1 }),
    ));
    expect(screen.getByRole("button", { name: "技能分类" })).toHaveTextContent("办公效率");
  });

  it("市场卡片安装技能后提示成功并标记已安装", async () => {
    const { api } = renderApp(skillsReady({
      installSkill: vi.fn(async () => [...installedSkills, {
        slug: "code-review",
        name: "代码审查",
        description: "逐行审查代码",
        version: null,
        source: "skillhub" as const,
        enabled: true,
        installedAt: "2026-11-22T00:00:00Z",
      }]),
    }));
    const user = await openSkillManager();
    await screen.findByText("代码审查");

    await user.click(screen.getByRole("button", { name: "安装 代码审查" }));

    await waitFor(() => expect(api.installSkill).toHaveBeenCalledWith("code-review"));
    expect(await screen.findByText("技能已安装")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "已安装 代码审查" })).toBeDisabled();
  });

  it("已安装面板可切换启用状态，卸载前弹出二次确认", async () => {
    const { api } = renderApp(skillsReady({
      setSkillEnabled: vi.fn(async (slug: string, enabled: boolean) =>
        installedSkills.map((skill) => (skill.slug === slug ? { ...skill, enabled } : skill))),
      uninstallSkill: vi.fn(async () => installedSkills.filter((skill) => skill.slug !== "pdf-tools")),
    }));
    const user = await openSkillManager();

    await screen.findByText("代码审查");
    await user.click(screen.getByRole("tab", { name: "已安装 2" }));

    expect(await screen.findByText("旧技能")).toBeInTheDocument();
    await user.click(screen.getByRole("switch", { name: "PDF 工具 启用开关" }));
    await waitFor(() => expect(api.setSkillEnabled).toHaveBeenCalledWith("pdf-tools", false));

    await user.click(screen.getByRole("button", { name: "卸载 PDF 工具" }));
    const dialog = await screen.findByRole("dialog", { name: "卸载技能" });
    expect(dialog).toHaveTextContent("PDF 工具");
    expect(api.uninstallSkill).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "确认卸载" }));
    await waitFor(() => expect(api.uninstallSkill).toHaveBeenCalledWith("pdf-tools"));
    expect(screen.queryByRole("dialog", { name: "卸载技能" })).not.toBeInTheDocument();
  });

  it("取消卸载时保留技能", async () => {
    const { api } = renderApp(skillsReady());
    const user = await openSkillManager();

    await screen.findByText("代码审查");
    await user.click(screen.getByRole("tab", { name: "已安装 2" }));
    await user.click(await screen.findByRole("button", { name: "卸载 旧技能" }));

    const dialog = await screen.findByRole("dialog", { name: "卸载技能" });
    expect(dialog).toHaveTextContent("旧技能");
    await user.click(within(dialog).getByRole("button", { name: "取消" }));

    expect(screen.queryByRole("dialog", { name: "卸载技能" })).not.toBeInTheDocument();
    expect(api.uninstallSkill).not.toHaveBeenCalled();
  });

  it("导入本地技能先打开导入弹窗，可选择文件夹或 ZIP", async () => {
    const { api } = renderApp(skillsReady({
      importCustomSkill: vi.fn(async () => ({ imported: null, skills: installedSkills })),
      importCustomZip: vi.fn(async () => ({ imported: null, skills: installedSkills })),
    }));
    const user = await openSkillManager();

    await screen.findByText("代码审查");
    await user.click(screen.getByRole("tab", { name: "已安装 2" }));
    await user.click(screen.getByRole("button", { name: "导入本地技能" }));

    const dialog = await screen.findByRole("dialog", { name: "导入技能" });
    expect(dialog).toHaveTextContent("文件夹或者 .zip 需要包含 SKILL.md 文件");

    await user.click(within(dialog).getByRole("button", { name: "选择技能文件夹" }));
    await waitFor(() => expect(api.importCustomSkill).toHaveBeenCalled());

    await user.click(within(dialog).getByRole("button", { name: "选择 ZIP 文件" }));
    await waitFor(() => expect(api.importCustomZip).toHaveBeenCalled());
  });

  it("技能选择位于输入框下的操作区左侧", async () => {
    renderApp(skillsReady());
    await screen.findByText("GPT");

    const picker = await screen.findByRole("button", { name: "选择技能" });

    expect(picker.closest(".composer-context")).not.toBeNull();
  });

  it("技能面板用开关控制当前会话使用的技能，默认全部关闭", async () => {
    const { api } = renderApp(skillsReady({
      getSkillContent: vi.fn(async () => ({ content: "# PDF 工具" })),
    }));
    const user = userEvent.setup();
    await screen.findByText("GPT");

    await user.click(await screen.findByRole("button", { name: "选择技能" }));

    expect(await screen.findByRole("menuitem", { name: /PDF 工具/ })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /旧技能/ })).not.toBeInTheDocument();

    const usageSwitch = screen.getByRole("switch", { name: "PDF 工具 会话使用开关" });
    expect(usageSwitch).toHaveAttribute("aria-checked", "false");

    await user.click(usageSwitch);
    expect(screen.getByRole("switch", { name: "PDF 工具 会话使用开关" })).toHaveAttribute("aria-checked", "true");
    expect(await screen.findByRole("button", { name: "已选择 1 个技能" })).toBeInTheDocument();

    await user.click(screen.getByRole("menuitem", { name: /PDF 工具/ }));
    const dialog = await screen.findByRole("dialog", { name: "PDF 工具" });
    await waitFor(() => expect(api.getSkillContent).toHaveBeenCalledWith("pdf-tools"));
    expect(within(dialog).queryByRole("button", { name: "设为当前会话技能" })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "关闭技能详情" }));

    const textarea = screen.getByPlaceholderText("今天想做些什么？");
    await user.type(textarea, "总结这份文件");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(api.sendMessage).toHaveBeenCalledWith({
      conversationId: "11111111-1111-4111-8111-111111111111",
      content: "总结这份文件",
      executionMode: "auto",
      skillSlugs: ["pdf-tools"],
    }));
  });

  it("打开已安装技能详情时读取 SKILL.md 内容", async () => {
    const { api } = renderApp(skillsReady({
      getSkillContent: vi.fn(async () => ({ content: "# PDF 工具\n\n用于拆分与合并 PDF。" })),
    }));
    const user = await openSkillManager();

    await screen.findByText("代码审查");
    await user.click(screen.getByRole("tab", { name: "已安装 2" }));
    await user.click(screen.getByRole("button", { name: "查看 PDF 工具 详情" }));

    const dialog = await screen.findByRole("dialog", { name: "PDF 工具" });
    await waitFor(() => expect(api.getSkillContent).toHaveBeenCalledWith("pdf-tools"));
    expect(dialog).toHaveTextContent("# PDF 工具");
    expect(dialog).toHaveTextContent("用于拆分与合并 PDF");

    await user.click(within(dialog).getByRole("button", { name: "关闭技能详情" }));
    expect(screen.queryByRole("dialog", { name: "PDF 工具" })).not.toBeInTheDocument();
  });

  it("未安装技能详情与已安装一样展示 SKILL.md 内容", async () => {
    const { api } = renderApp(skillsReady({
      getMarketSkillContent: vi.fn(async () => ({ content: "# 代码审查\n\n逐行检查改动。" })),
    }));
    const user = await openSkillManager();

    await screen.findByText("代码审查");
    await user.click(screen.getByRole("button", { name: "查看 代码审查 详情" }));

    const dialog = await screen.findByRole("dialog", { name: "代码审查" });
    await waitFor(() => expect(api.getMarketSkillContent).toHaveBeenCalledWith("code-review"));
    expect(dialog).toHaveTextContent("逐行检查改动");
    expect(api.getSkillContent).not.toHaveBeenCalled();
  });

  it("切换会话时恢复该会话使用的技能", async () => {
    const { api } = renderApp(skillsReady({
      listConversations: vi.fn(async () => [{
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        title: "历史会话",
        updated_at: "2026-11-22T00:00:00Z",
        workspace_id: null,
      }]),
      getSkillSelection: vi.fn(async () => ["pdf-tools"]),
    }));
    const user = userEvent.setup();
    await screen.findByText("历史会话");

    await user.click(screen.getByText("历史会话"));

    await waitFor(() => expect(api.getConversationMessages).toHaveBeenCalledWith("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"));
    expect(await screen.findByRole("button", { name: "已选择 1 个技能" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "已选择 1 个技能" }));
    expect(await screen.findByRole("switch", { name: "PDF 工具 会话使用开关" })).toHaveAttribute("aria-checked", "true");
  });
});
