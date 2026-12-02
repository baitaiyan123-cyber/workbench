import { render } from "@testing-library/react";
import { vi } from "vitest";

import { AppRoot } from "../../src/renderer/AppRoot";
import type { AgentDesktopApi, RendererEvent } from "../../src/renderer/types";
import { createDesktopApi } from "./desktop-api";

export function setupDesktop(overrides: Partial<AgentDesktopApi> = {}) {
  let listener: ((event: RendererEvent) => void) | null = null;
  const api = createDesktopApi({
    onAgentEvent: vi.fn((callback: (event: RendererEvent) => void) => {
      listener = callback;
      return () => {
        listener = null;
      };
    }),
    ...overrides,
  });
  window.agentDesktop = api;
  return {
    api,
    emit: (event: RendererEvent) => {
      if (!listener) throw new Error("agent 事件监听尚未注册");
      listener(event);
    },
  };
}

export function renderApp(overrides: Partial<AgentDesktopApi> = {}) {
  const desktop = setupDesktop(overrides);
  const utils = render(<AppRoot />);
  return { ...utils, ...desktop };
}
