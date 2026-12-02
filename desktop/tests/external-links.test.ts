import { describe, expect, it, vi } from "vitest";

import { isExternalHttpUrl, registerExternalLinkHandlers, type WebContentsLike } from "../src/main/external-links";

function makeContents(currentUrl = "http://127.0.0.1:5173/") {
  const openHandler = vi.fn();
  const willNavigate = vi.fn();
  const contents: WebContentsLike = {
    setWindowOpenHandler: (handler) => openHandler(handler),
    on: (_event, listener) => willNavigate(listener),
    getURL: () => currentUrl,
  };
  return {
    contents,
    invokeWindowOpen: (url: string) => openHandler.mock.calls[0][0]({ url }),
    invokeWillNavigate: (url: string) => {
      const event = { preventDefault: vi.fn() };
      willNavigate.mock.calls[0][0](event, url);
      return event;
    },
  };
}

describe("外部链接处理", () => {
  it("isExternalHttpUrl 只认 http/https 前缀", () => {
    expect(isExternalHttpUrl("https://example.com")).toBe(true);
    expect(isExternalHttpUrl("http://example.com")).toBe(true);
    expect(isExternalHttpUrl("file:///a.html")).toBe(false);
    expect(isExternalHttpUrl("data:text/html,x")).toBe(false);
    expect(isExternalHttpUrl("vbscript:alert(1)")).toBe(false);
  });

  it("window.open 的 http(s) 链接 deny 并外开", () => {
    const { contents, invokeWindowOpen } = makeContents();
    const openExternal = vi.fn();
    registerExternalLinkHandlers(contents, openExternal);

    expect(invokeWindowOpen("https://example.com")).toEqual({ action: "deny" });
    expect(openExternal).toHaveBeenCalledWith("https://example.com");
  });

  it("window.open 的非 http(s) 链接 deny 但不外开", () => {
    const { contents, invokeWindowOpen } = makeContents();
    const openExternal = vi.fn();
    registerExternalLinkHandlers(contents, openExternal);

    expect(invokeWindowOpen("javascript:alert(1)")).toEqual({ action: "deny" });
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("will-navigate 到 http(s) 外部链接阻止导航并外开", () => {
    const { contents, invokeWillNavigate } = makeContents();
    const openExternal = vi.fn();
    registerExternalLinkHandlers(contents, openExternal);

    const event = invokeWillNavigate("https://example.com/docs");
    expect(event.preventDefault).toHaveBeenCalled();
    expect(openExternal).toHaveBeenCalledWith("https://example.com/docs");
  });

  it("will-navigate 刷新当前页（同 URL）放行且不外开", () => {
    const { contents, invokeWillNavigate } = makeContents("http://127.0.0.1:5173/");
    const openExternal = vi.fn();
    registerExternalLinkHandlers(contents, openExternal);

    const event = invokeWillNavigate("http://127.0.0.1:5173/");
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("will-navigate 到非 http(s) 放行且不外开", () => {
    const { contents, invokeWillNavigate } = makeContents("file:///app/index.html");
    const openExternal = vi.fn();
    registerExternalLinkHandlers(contents, openExternal);

    const event = invokeWillNavigate("file:///app/index.html");
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();

    const dataEvent = invokeWillNavigate("data:text/html,x");
    expect(dataEvent.preventDefault).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
  });
});
