import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { renderApp } from "../helpers/render-app";

function accountApi(overrides: Record<string, unknown> = {}) {
  return {
    getAuthState: vi.fn(async () => ({ authenticated: true, email: "bty.bai@example.com" })),
    ...overrides,
  };
}

describe("AccountPanel", () => {
  it("展示网络头像与账户名称", async () => {
    renderApp(accountApi());
    await screen.findByText("可直接开始聊天");

    const trigger = screen.getByRole("button", { name: "账户菜单" });
    const avatar = trigger.querySelector(".account-avatar img");
    expect(avatar).not.toBeNull();
    expect(avatar).toHaveAttribute("src", expect.stringContaining("bty.bai%40example.com"));
    expect(within(trigger).getByText("bty.bai")).toBeInTheDocument();
    expect(trigger).toHaveAttribute("title", "bty.bai@example.com");
  });

  it("头像加载失败时回退到首字母", async () => {
    renderApp(accountApi());
    await screen.findByText("可直接开始聊天");

    const trigger = screen.getByRole("button", { name: "账户菜单" });
    const avatar = trigger.querySelector(".account-avatar img") as HTMLImageElement;
    fireEvent.error(avatar);

    expect(trigger.querySelector(".account-avatar img")).not.toBeInTheDocument();
    expect(within(trigger).getByText("B")).toBeInTheDocument();
  });

  it("账户菜单只包含设置和退出登录", async () => {
    renderApp(accountApi());
    await screen.findByText("可直接开始聊天");
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "账户菜单" }));

    const menu = await screen.findByRole("menu");
    const items = within(menu).getAllByRole("menuitem");
    expect(items).toHaveLength(2);
    expect(within(menu).getByRole("menuitem", { name: "设置" })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "退出登录" })).toBeInTheDocument();
  });

  it("点击设置提示正在设计中", async () => {
    renderApp(accountApi());
    await screen.findByText("可直接开始聊天");
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "账户菜单" }));
    await user.click(await screen.findByRole("menuitem", { name: "设置" }));

    expect(await screen.findByText("功能正在设计中")).toBeInTheDocument();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("点击退出登录先弹出确认框，取消后不调用接口", async () => {
    const { api } = renderApp(accountApi());
    await screen.findByText("可直接开始聊天");
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "账户菜单" }));
    await user.click(await screen.findByRole("menuitem", { name: "退出登录" }));

    const dialog = await screen.findByRole("dialog", { name: "确认退出登录" });
    expect(within(dialog).getByText("确认退出登录?")).toBeInTheDocument();
    expect(within(dialog).getByText("退出登录会停止所有执行中的任务，请谨慎操作。")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "取消" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(api.logout).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "账户菜单" })).toBeInTheDocument();
  });

  it("确认退出登录后调用接口并回到登录表单", async () => {
    const { api } = renderApp(accountApi());
    await screen.findByText("可直接开始聊天");
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "账户菜单" }));
    await user.click(await screen.findByRole("menuitem", { name: "退出登录" }));

    const dialog = await screen.findByRole("dialog", { name: "确认退出登录" });
    await user.click(within(dialog).getByRole("button", { name: "退出登录" }));

    await waitFor(() => expect(api.logout).toHaveBeenCalledTimes(1));
    expect(await screen.findByLabelText("邮箱")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "账户菜单" })).not.toBeInTheDocument();
  });
});
