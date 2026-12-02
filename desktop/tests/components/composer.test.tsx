import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { renderApp } from "../helpers/render-app";
import type { ModelView } from "../../src/renderer/types";
import "../../src/renderer/styles.css";

const model: ModelView = {
  id: "model-1",
  name: "GPT",
  provider: "openai",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4o",
  contextWindowTokens: 300_000,
};

function authenticatedWithModel() {
  return {
    getAuthState: vi.fn(async () => ({ authenticated: true })),
    listModels: vi.fn(async () => ({ activeModelId: model.id, models: [model] })),
  };
}

describe("Composer", () => {
  it("新会话使用居中且更高的输入框布局", async () => {
    const { container } = renderApp(authenticatedWithModel());
    await screen.findByText("GPT");

    const composer = container.querySelector(".composer");
    const textarea = composer?.querySelector("textarea");
    expect(composer).toHaveClass("composer-centered");
    expect(textarea).toHaveAttribute("rows", "3");
    const styles = readFileSync(resolve(process.cwd(), "src/renderer/styles.css"), "utf8");
    expect(styles).toContain(".composer.composer-centered textarea { min-height: 164px; }");
  });

  it("回车发送消息并在发送后清空输入框", async () => {
    const { api } = renderApp(authenticatedWithModel());
    await screen.findByText("GPT");
    const user = userEvent.setup();
    const textarea = screen.getByPlaceholderText("今天想做些什么？");

    await user.type(textarea, "你好");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(api.sendMessage).toHaveBeenCalledWith({
      conversationId: "11111111-1111-4111-8111-111111111111",
      content: "你好",
      executionMode: "auto",
    }));
    expect(vi.mocked(api.ensureConversation).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(api.sendMessage).mock.invocationCallOrder[0]);
    await waitFor(() => expect(textarea).toHaveValue(""));
    expect(screen.getByText("你好")).toBeInTheDocument();
  });

  it("Shift+Enter 换行且中文输入法回车不会发送", async () => {
    const { api } = renderApp(authenticatedWithModel());
    await screen.findByText("GPT");
    const user = userEvent.setup();
    const textarea = screen.getByPlaceholderText("今天想做些什么？");

    await user.type(textarea, "第一行{Shift>}{Enter}{/Shift}第二行");

    expect(textarea).toHaveValue("第一行\n第二行");
    expect(api.sendMessage).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, { key: "Enter", isComposing: true });

    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it("任务执行中发送按钮变为停止按钮，点击后取消运行", async () => {
    const { api, emit } = renderApp(authenticatedWithModel());
    await screen.findByText("GPT");
    const user = userEvent.setup();
    const textarea = screen.getByPlaceholderText("今天想做些什么？");

    await user.type(textarea, "写一个排序函数");
    await user.keyboard("{Enter}");

    const stop = await screen.findByRole("button", { name: "停止生成" });
    expect(screen.queryByRole("button", { name: "发送消息" })).not.toBeInTheDocument();
    await waitFor(() => expect(stop).toBeEnabled());

    await user.click(stop);

    await waitFor(() => expect(api.cancelRun).toHaveBeenCalledWith("run-1"));

    act(() => {
      emit({ type: "run.event", runId: "run-1", eventName: "run.cancelled", data: {} });
    });

    expect(await screen.findByRole("button", { name: "发送消息" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "停止生成" })).not.toBeInTheDocument();
  });

  it("取消接口成功但没有终态事件时也结束执行状态", async () => {
    const { api } = renderApp(authenticatedWithModel());
    await screen.findByText("GPT");
    const user = userEvent.setup();
    const textarea = screen.getByPlaceholderText("今天想做些什么？");

    await user.type(textarea, "停止一个协作任务");
    await user.keyboard("{Enter}");
    const stop = await screen.findByRole("button", { name: "停止生成" });
    await user.click(stop);

    await waitFor(() => expect(api.cancelRun).toHaveBeenCalledWith("run-1"));
    expect(await screen.findByRole("button", { name: "发送消息" })).toBeInTheDocument();
  });

  it("任务执行中回车不会重复发送消息", async () => {
    const { api } = renderApp(authenticatedWithModel());
    await screen.findByText("GPT");
    const user = userEvent.setup();
    const textarea = screen.getByPlaceholderText("今天想做些什么？");

    await user.type(textarea, "第一条");
    await user.keyboard("{Enter}");
    await screen.findByRole("button", { name: "停止生成" });

    await user.type(textarea, "第二条");
    await user.keyboard("{Enter}");

    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(textarea).toHaveValue("第二条");
  });

  it("未配置模型时打开模型配置弹框并保留输入", async () => {
    const { api } = renderApp({ getAuthState: vi.fn(async () => ({ authenticated: true })) });
    await screen.findByText("配置模型");
    const user = userEvent.setup();
    const textarea = screen.getByPlaceholderText("今天想做些什么？");

    await user.type(textarea, "你好");
    await user.keyboard("{Enter}");

    expect(await screen.findByRole("dialog", { name: "配置自定义模型" })).toBeInTheDocument();
    expect(await screen.findByText("发送消息前请先配置一个模型")).toBeInTheDocument();
    expect(textarea).toHaveValue("你好");
    expect(api.sendMessage).not.toHaveBeenCalled();
  });
});
