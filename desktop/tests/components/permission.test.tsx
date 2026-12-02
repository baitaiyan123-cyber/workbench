import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { renderApp } from "../helpers/render-app";
import type { PermissionMode } from "../../src/renderer/types";

function permissionApi(initial: PermissionMode = "default") {
  return {
    getAuthState: vi.fn(async () => ({ authenticated: true })),
    getPermissionMode: vi.fn(async () => initial),
    setPermissionMode: vi.fn(async (mode: PermissionMode) => mode),
  };
}

describe("PermissionPicker", () => {
  it("默认权限菜单展示说明，开启完全访问需要确认风险", async () => {
    const api = permissionApi();
    renderApp(api);
    await screen.findByText("默认权限");
    const user = userEvent.setup();

    await user.click(screen.getByTitle("权限设置"));
    expect(await screen.findByText(/当前为默认权限/)).toBeInTheDocument();
    expect(screen.getByText(/终端命令会在系统沙箱中执行/)).toBeInTheDocument();
    const toggle = screen.getByRole("switch", { name: "允许完全访问" });
    expect(toggle).toHaveAttribute("aria-checked", "false");

    await user.click(toggle);

    const dialog = await screen.findByRole("dialog", { name: "确认允许完全访问" });
    expect(within(dialog).getByText("文件操作")).toBeInTheDocument();
    expect(within(dialog).getByText("终端命令")).toBeInTheDocument();
    expect(within(dialog).getByText("访问互联网")).toBeInTheDocument();

    const confirmButton = within(dialog).getByRole("button", { name: "允许完全访问" });
    expect(confirmButton).toBeDisabled();

    await user.click(within(dialog).getByRole("checkbox"));
    expect(confirmButton).toBeEnabled();

    await user.click(confirmButton);

    await waitFor(() => expect(api.setPermissionMode).toHaveBeenCalledWith("full"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByText("已允许完全访问")).toBeInTheDocument();
    expect(screen.getByText("完全访问")).toBeInTheDocument();
  });

  it("取消风险确认不会修改权限", async () => {
    const api = permissionApi();
    renderApp(api);
    await screen.findByText("默认权限");
    const user = userEvent.setup();

    await user.click(screen.getByTitle("权限设置"));
    await user.click(await screen.findByRole("switch", { name: "允许完全访问" }));
    const dialog = await screen.findByRole("dialog", { name: "确认允许完全访问" });

    await user.click(within(dialog).getByRole("button", { name: "取消" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(api.setPermissionMode).not.toHaveBeenCalled();
    expect(screen.getByText("默认权限")).toBeInTheDocument();
  });

  it("完全访问状态下关闭开关会切回默认权限", async () => {
    const api = permissionApi("full");
    renderApp(api);
    await screen.findByText("完全访问");
    const user = userEvent.setup();

    await user.click(screen.getByTitle("权限设置"));
    expect(await screen.findByText(/当前为完全访问权限/)).toBeInTheDocument();
    expect(screen.getByText(/终端命令会在系统沙箱中自动执行/)).toBeInTheDocument();
    const toggle = screen.getByRole("switch", { name: "允许完全访问" });
    expect(toggle).toHaveAttribute("aria-checked", "true");

    await user.click(toggle);

    await waitFor(() => expect(api.setPermissionMode).toHaveBeenCalledWith("default"));
    expect(await screen.findByText("已切换为默认权限")).toBeInTheDocument();
    expect(screen.getByText("默认权限")).toBeInTheDocument();
  });
});
