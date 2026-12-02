import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { renderApp } from "../helpers/render-app";
import type { ModelView } from "../../src/renderer/types";

const catalog = {
  providers: [
    { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1" },
    { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1" },
    { id: "custom", label: "自定义", baseUrl: "" },
  ],
  error: null,
};

function modelApi(overrides: Record<string, unknown> = {}) {
  return {
    getAuthState: vi.fn(async () => ({ authenticated: true })),
    listModelCatalog: vi.fn(async () => catalog),
    ...overrides,
  };
}

async function openCreateDialog(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByText("可直接开始聊天");
  await user.click(screen.getByTitle("选择模型"));
  await user.click(await screen.findByRole("menuitem", { name: /配置自定义模型/ }));
  return screen.findByRole("dialog", { name: "配置自定义模型" });
}

const savedModel: ModelView = {
  id: "model-1",
  name: "GPT",
  provider: "openai",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4o",
  contextWindowTokens: 300_000,
};

describe("ModelDialog", () => {
  it("接口地址或 API Key 失焦后自动拉取模型列表", async () => {
    const testModel = vi.fn(async () => ({ ok: true, message: "ok", models: ["gpt-4o", "gpt-4o-mini"] }));
    const { api } = renderApp(modelApi({ testModel }));
    const user = userEvent.setup();
    await openCreateDialog(user);

    expect(api.listModelCatalog).toHaveBeenCalled();

    const apiKey = screen.getByLabelText("API Key");
    await user.type(apiKey, "sk-test");
    fireEvent.blur(apiKey);

    await waitFor(() => expect(testModel).toHaveBeenCalledWith({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-test",
    }));

    const select = await screen.findByRole("combobox", { name: "模型名称" });
    expect(select.tagName).toBe("BUTTON");
    expect(select).toHaveTextContent("gpt-4o");
    expect(screen.queryByRole("option", { name: "gpt-4o" })).not.toBeInTheDocument();

    await user.click(select);
    expect(await screen.findByRole("option", { name: "gpt-4o" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "gpt-4o-mini" })).toBeInTheDocument();
    expect(await screen.findByText("已加载 2 个可用模型")).toBeInTheDocument();
  });

  it("丢弃地址或密钥已变化后的过期模型列表响应", async () => {
    let resolveFirst!: (value: { ok: boolean; message: string; models: string[] }) => void;
    const testModel = vi.fn()
      .mockImplementationOnce(() => new Promise<{ ok: boolean; message: string; models: string[] }>((resolve) => {
        resolveFirst = resolve;
      }))
      .mockResolvedValueOnce({ ok: true, message: "ok", models: ["new-model"] });
    renderApp(modelApi({ testModel }));
    const user = userEvent.setup();
    await openCreateDialog(user);

    const baseUrl = screen.getByLabelText("接口地址");
    const apiKey = screen.getByLabelText("API Key");

    fireEvent.change(baseUrl, { target: { value: "https://a.example/v1" } });
    await user.type(apiKey, "sk-a");
    fireEvent.blur(apiKey);
    await Promise.resolve();

    fireEvent.change(baseUrl, { target: { value: "https://b.example/v1" } });
    fireEvent.blur(baseUrl);

    const select = await screen.findByRole("combobox", { name: "模型名称" });
    expect(select.tagName).toBe("BUTTON");
    await waitFor(() => expect(select).toHaveTextContent("new-model"));

    await act(async () => {
      resolveFirst({ ok: true, message: "ok", models: ["old-model"] });
      await Promise.resolve();
    });

    expect(select).toHaveTextContent("new-model");
    expect(select).not.toHaveTextContent("old-model");
  });

  it("上下文窗口提供 300K/600K/1M 并以所选值保存", async () => {
    const saveModel = vi.fn(async () => ({ activeModelId: "model-new", models: [savedModel] }));
    renderApp(modelApi({ saveModel }));
    const user = userEvent.setup();
    const dialog = await openCreateDialog(user);

    const contextWindow = screen.getByLabelText("上下文窗口");
    expect(contextWindow).toHaveTextContent("300K");
    expect(screen.queryByRole("option", { name: "600K" })).not.toBeInTheDocument();

    await user.click(contextWindow);
    expect(await screen.findByRole("option", { name: "600K" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "1M" })).toBeInTheDocument();

    await user.click(screen.getByRole("option", { name: "1M" }));
    expect(contextWindow).toHaveTextContent("1M");
    await user.type(screen.getByLabelText("模型名称"), "my-model");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));

    await waitFor(() => expect(saveModel).toHaveBeenCalledWith({
      name: "my-model",
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "my-model",
      contextWindowTokens: 1_000_000,
      apiKey: "",
    }));
    expect(await screen.findByText("模型已保存")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("下拉菜单宽度与选择框父级宽度一致", async () => {
    renderApp(modelApi());
    const user = userEvent.setup();
    await openCreateDialog(user);

    const contextWindow = screen.getByLabelText("上下文窗口");
    vi.spyOn(contextWindow, "getBoundingClientRect").mockReturnValue({
      width: 380,
      height: 36,
      top: 100,
      bottom: 136,
      left: 200,
      right: 580,
      x: 200,
      y: 100,
      toJSON: () => ({}),
    } as DOMRect);

    await user.click(contextWindow);
    const menu = await screen.findByRole("listbox");
    expect(menu).toHaveStyle({ width: "380px" });
  });

  it("编辑已保存模型时保留原配置并用留空的密钥提交", async () => {
    const updateModel = vi.fn(async () => ({ activeModelId: savedModel.id, models: [savedModel] }));
    const { api } = renderApp({
      getAuthState: vi.fn(async () => ({ authenticated: true })),
      listModels: vi.fn(async () => ({ activeModelId: savedModel.id, models: [savedModel] })),
      listModelCatalog: vi.fn(async () => catalog),
      updateModel,
    });
    await screen.findByText("GPT");
    const user = userEvent.setup();

    await user.click(screen.getByTitle("选择模型"));
    await user.click(await screen.findByLabelText("编辑模型"));

    const dialog = await screen.findByRole("dialog", { name: "编辑模型" });
    expect(screen.getByLabelText("接口地址")).toHaveValue("https://api.openai.com/v1");
    expect(screen.getByLabelText("模型名称")).toHaveValue("gpt-4o");
    expect(screen.getByLabelText("API Key")).toHaveValue("");

    await user.click(within(dialog).getByRole("button", { name: "保存" }));

    await waitFor(() => expect(updateModel).toHaveBeenCalledWith("model-1", {
      name: "gpt-4o",
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o",
      contextWindowTokens: 300_000,
      apiKey: "",
    }));
    expect(await screen.findByText("模型已更新")).toBeInTheDocument();
    expect(api.updateModel).toHaveBeenCalled();
  });

  it("正在使用的模型不能删除", async () => {
    renderApp({
      getAuthState: vi.fn(async () => ({ authenticated: true })),
      listModels: vi.fn(async () => ({ activeModelId: savedModel.id, models: [savedModel] })),
      listModelCatalog: vi.fn(async () => catalog),
    });
    await screen.findByText("GPT");
    const user = userEvent.setup();

    await user.click(screen.getByTitle("选择模型"));

    const deleteButton = await screen.findByLabelText("删除模型");
    expect(deleteButton).toBeDisabled();
    expect(deleteButton).toHaveAttribute("title", "正在使用，无法删除");
  });

  it("配置弹框只能通过显式关闭按钮关闭", async () => {
    renderApp(modelApi());
    const user = userEvent.setup();
    const dialog = await openCreateDialog(user);

    fireEvent.click(document.querySelector(".model-dialog-backdrop") as HTMLElement);
    expect(dialog).toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(dialog).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
