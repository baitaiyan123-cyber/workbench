import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { renderApp } from "../helpers/render-app";

const authenticated = { getAuthState: vi.fn(async () => ({ authenticated: true })) };

describe("AppShell", () => {
  it("在侧边栏展示 Workbench 品牌 Logo", async () => {
    renderApp(authenticated);

    await screen.findByText("可直接开始聊天");

    const logo = screen.getByRole("img", { name: "Workbench logo" });
    expect(logo).toHaveAttribute("src", expect.stringContaining("workbench-logo-mark"));
    expect(logo.closest(".brand")).toHaveClass("sidebar-brand");
    expect(screen.getByText("WorkBench")).toHaveClass("brand-wordmark");
  });

  it("渲染双栏布局与会话空状态", async () => {
    const { container } = renderApp(authenticated);

    await screen.findByText("可直接开始聊天");

    expect(container.querySelector(".shell")).toBeInTheDocument();
    expect(container.querySelector(".layout")).toBeInTheDocument();
    expect(container.querySelector(".sidebar")).toBeInTheDocument();
    expect(container.querySelector(".main-panel")).toBeInTheDocument();
    expect(container.querySelector("#chat")).toBeInTheDocument();
    expect(screen.getByText("准备好开始聊天")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("今天想做些什么？")).toBeEnabled();
    expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled();
  });

  it("未登录时禁用聊天输入并展示登录表单", async () => {
    renderApp();

    const input = await screen.findByPlaceholderText("请先登录后才能继续聊天");

    expect(input).toBeDisabled();
    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();
    expect(screen.getByLabelText("邮箱")).toBeInTheDocument();
    expect(screen.getByLabelText("密码")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "登录" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "注册" })).toBeInTheDocument();
  });

  it("可以收起并重新展开侧边栏", async () => {
    const { container } = renderApp(authenticated);
    await screen.findByText("可直接开始聊天");
    const user = userEvent.setup();

    const collapse = screen.getByRole("button", { name: "收起侧边栏" });
    expect(collapse).toHaveAttribute("title", "收起侧边栏");
    expect(container.querySelector(".sidebar")).toBeInTheDocument();

    await user.click(collapse);

    expect(container.querySelector(".layout")).toHaveClass("sidebar-collapsed");
    expect(container.querySelector(".sidebar")).not.toBeInTheDocument();
    const expand = screen.getByRole("button", { name: "展开侧边栏" });
    expect(expand).toHaveAttribute("title", "展开侧边栏");

    await user.click(expand);

    expect(container.querySelector(".layout")).not.toHaveClass("sidebar-collapsed");
    expect(container.querySelector(".sidebar")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "收起侧边栏" })).toBeInTheDocument();
  });

  it("全屏收起侧边栏时展开按钮与标题移近聊天内容", async () => {
    let listener: ((value: boolean) => void) | null = null;
    const { container, emit } = renderApp({
      getAuthState: vi.fn(async () => ({ authenticated: true })),
      onFullscreenChange: vi.fn((callback: (value: boolean) => void) => {
        listener = callback;
        return () => {
          listener = null;
        };
      }),
    });
    await screen.findByText("可直接开始聊天");
    const user = userEvent.setup();

    act(() => {
      emit({
        type: "conversation.list",
        conversations: [
          { id: "conv-1", title: "全屏布局", updatedAt: "2026-11-23T00:00:00Z", workspaceId: null, workspaceName: null },
        ],
      });
      emit({ type: "conversation.opened", conversationId: "conv-1", messages: [] });
    });
    await user.click(screen.getByRole("button", { name: "收起侧边栏" }));

    const layout = container.querySelector(".layout");
    expect(layout).not.toHaveClass("is-fullscreen");
    expect(listener).not.toBeNull();

    act(() => listener!(true));
    expect(layout).toHaveClass("is-fullscreen");

    act(() => listener!(false));
    expect(layout).not.toHaveClass("is-fullscreen");
  });

  it("新会话不展示顶部白条，打开会话后展示标题", async () => {
    const { container, emit } = renderApp(authenticated);
    await screen.findByText("可直接开始聊天");

    expect(container.querySelector(".main-topbar")).not.toBeInTheDocument();
    expect(container.querySelector(".status-tray")).toBeInTheDocument();

    act(() => {
      emit({
        type: "conversation.list",
        conversations: [
          { id: "conv-1", title: "优化侧边栏布局", updatedAt: "2026-11-23T00:00:00Z", workspaceId: null, workspaceName: null },
        ],
      });
      emit({ type: "conversation.opened", conversationId: "conv-1", messages: [] });
    });

    const topbar = container.querySelector(".main-topbar");
    expect(topbar).not.toBeNull();
    const heading = await screen.findByRole("heading", { name: "优化侧边栏布局" });
    expect(topbar).toContainElement(heading);
  });

  it("状态信息悬浮在右上角", async () => {
    const { container } = renderApp(authenticated);
    await screen.findByText("可直接开始聊天");

    expect(container.querySelector(".status-tray")).toHaveTextContent("可直接开始聊天");
    expect(container.querySelector(".status-context")).not.toBeInTheDocument();
  });

  it("打开历史会话时从已持久化的用量恢复环形指示", async () => {
    const withUsage = {
      getAuthState: vi.fn(async () => ({ authenticated: true })),
      listConversations: vi.fn(async () => [
        {
          id: "conv-1",
          title: "带用量的会话",
          updated_at: "2026-11-23T00:00:00Z",
          workspace_id: null,
          last_input_tokens: 10000,
          last_output_tokens: 200,
          context_window_tokens: 100000,
          context_usage_ratio: 0.1,
          compression_count: 1,
        },
      ]),
    };
    const { container } = renderApp(withUsage);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "带用量的会话" }));

    const tooltip = await screen.findByText("10.0% · 10k/100k 上下文已使用 · 压缩 1 次");
    expect(container.querySelector(".composer")).toContainElement(tooltip);
  });

  it("上下文用量展示在输入框的环形指示里", async () => {
    const { container, emit } = renderApp(authenticated);
    await screen.findByText("可直接开始聊天");

    act(() => {
      emit({
        type: "run.event",
        eventName: "run.usage",
        data: {
          input_tokens: 12000,
          output_tokens: 180,
          context_window_tokens: 100000,
          context_usage_ratio: 0.12,
          compression_count: 2,
          compression_applied: true,
        },
      });
    });

    const tooltip = await screen.findByText("12.0% · 12k/100k 上下文已使用 · 压缩 2 次");
    expect(container.querySelector(".composer")).toContainElement(tooltip);
    expect(container.querySelector(".context-ring")).toBeInTheDocument();
  });
});
