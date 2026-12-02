import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderApp } from "../helpers/render-app";
import type { RendererEvent } from "../../src/renderer/types";

let frames: Map<number, FrameRequestCallback>;
let nextFrameId: number;

beforeEach(() => {
  frames = new Map();
  nextFrameId = 1;
  vi.stubGlobal("requestAnimationFrame", vi.fn((callback: FrameRequestCallback) => {
    const id = nextFrameId++;
    frames.set(id, callback);
    return id;
  }));
  vi.stubGlobal("cancelAnimationFrame", vi.fn((id: number) => {
    frames.delete(id);
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function flushFrames() {
  act(() => {
    const pending = [...frames.values()];
    frames.clear();
    for (const frame of pending) frame(0);
  });
}

function setScrollSize(element: HTMLElement, scrollHeight: number) {
  Object.defineProperty(element, "scrollHeight", { configurable: true, value: scrollHeight });
  Object.defineProperty(element, "clientHeight", { configurable: true, value: 200 });
}

async function setupChat() {
  const utils = renderApp({ getAuthState: vi.fn(async () => ({ authenticated: true })) });
  await screen.findByText("可直接开始聊天");
  const chat = document.querySelector("#chat") as HTMLElement;
  setScrollSize(chat, 1000);
  return { ...utils, chat };
}

function emitProgress(emit: (event: RendererEvent) => void) {
  act(() => {
    emit({
      type: "run.event",
      eventName: "agent.progress",
      data: { stage: "tool", status: "running", title: "读取文件", summary: "src/a.ts" },
    });
  });
}

describe("聊天自动滚动", () => {
  it("初始滚动到底部，程序化滚动不会暂停跟随", async () => {
    const { chat, emit } = await setupChat();

    flushFrames();
    expect(chat.scrollTop).toBe(800);

    fireEvent.scroll(chat);
    expect(chat.scrollTop).toBe(800);

    setScrollSize(chat, 1200);
    emitProgress(emit);
    flushFrames();

    expect(chat.scrollTop).toBe(1000);
  });

  it("用户上滑后暂停自动滚动", async () => {
    const { chat, emit } = await setupChat();
    flushFrames();

    chat.scrollTop = 300;
    fireEvent.scroll(chat);

    setScrollSize(chat, 1400);
    emitProgress(emit);
    flushFrames();

    expect(chat.scrollTop).toBe(300);
  });

  it("新建会话后恢复自动滚动", async () => {
    const { chat, emit } = await setupChat();
    flushFrames();

    chat.scrollTop = 300;
    fireEvent.scroll(chat);
    setScrollSize(chat, 1400);
    emitProgress(emit);
    flushFrames();
    expect(chat.scrollTop).toBe(300);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /新建会话/ }));
    flushFrames();
    expect(chat.scrollTop).toBe(1200);

    setScrollSize(chat, 1600);
    emitProgress(emit);
    flushFrames();
    expect(chat.scrollTop).toBe(1400);
  });
});
