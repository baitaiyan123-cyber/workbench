import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderApp } from "../helpers/render-app";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function renderLoggedOut() {
  const utils = renderApp();
  await screen.findByText("请登录后继续聊天");
  return utils;
}

function showValidationToast() {
  fireEvent.click(screen.getByRole("button", { name: "登录" }));
}

describe("ToastStack", () => {
  it("提示消息 5 秒后自动关闭", async () => {
    await renderLoggedOut();
    vi.useFakeTimers();

    showValidationToast();
    expect(screen.getByText("信息不完整")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(screen.getByText("信息不完整")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText("信息不完整")).not.toBeInTheDocument();
  });

  it("可以手动关闭提示消息", async () => {
    await renderLoggedOut();

    showValidationToast();
    expect(screen.getByText("信息不完整")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关闭通知" }));

    expect(screen.queryByText("信息不完整")).not.toBeInTheDocument();
  });

  it("卸载时清理自动关闭定时器", async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");
    const { unmount } = await renderLoggedOut();
    vi.useFakeTimers();

    showValidationToast();
    expect(screen.getByText("信息不完整")).toBeInTheDocument();

    unmount();

    expect(clearTimeoutSpy).toHaveBeenCalled();
  });
});
