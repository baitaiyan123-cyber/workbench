import { BrowserWindow, shell } from "electron";

import { registerExternalLinkHandlers } from "./external-links";

let previewWindow: BrowserWindow | null = null;

export function buildPreviewDataUrl(html: string): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

export async function showHtmlPreviewWindow(
  parent: BrowserWindow | null,
  html: string,
): Promise<void> {
  if (!parent || parent.isDestroyed()) return;
  if (previewWindow && !previewWindow.isDestroyed()) {
    await previewWindow.loadURL(buildPreviewDataUrl(html));
    previewWindow.show();
    previewWindow.focus();
    return;
  }

  const window = new BrowserWindow({
    width: 960,
    height: 720,
    show: false,
    title: "HTML 预览",
    parent,
    backgroundColor: "#ffffff",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  previewWindow = window;
  window.on("closed", () => {
    if (previewWindow === window) previewWindow = null;
  });
  window.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.key !== "Escape") return;
    event.preventDefault();
    window.close();
  });
  registerExternalLinkHandlers(window.webContents, (url) => void shell.openExternal(url));
  await window.loadURL(buildPreviewDataUrl(html));
  if (!window.isDestroyed()) window.show();
}
