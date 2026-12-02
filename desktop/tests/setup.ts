import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";

import { createDesktopApi } from "./helpers/desktop-api";

afterEach(() => {
  if (typeof document !== "undefined") cleanup();
});

beforeEach(() => {
  if (typeof window === "undefined") return;
  window.agentDesktop = createDesktopApi();
  if (typeof window.crypto.randomUUID !== "function") {
    Object.defineProperty(window.crypto, "randomUUID", {
      configurable: true,
      value: () => `notice-${Math.random().toString(16).slice(2)}`,
    });
  }
});
