import { BrowserWindow } from "electron";
import { readFile } from "node:fs/promises";

let aboutWindow: BrowserWindow | null = null;
const ABOUT_CLOSE_URL = "workbench://close";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] ?? character);
}

export function buildAboutPage(iconDataUrl: string, appName: string, version: string): string {
  const safeAppName = escapeHtml(appName);
  const safeVersion = escapeHtml(version);
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>关于 ${safeAppName}</title>
    <style>
      :root { color: #202124; background: #ffffff; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
      * { box-sizing: border-box; }
      html, body { width: 100%; height: 100%; margin: 0; }
      body { position: relative; display: grid; place-items: center; padding: 28px; text-align: center; }
      main { display: grid; justify-items: center; gap: 10px; }
      img { display: block; width: 116px; height: 116px; object-fit: contain; }
      h1 { margin: 4px 0 0; font-size: 20px; font-weight: 700; }
      p { margin: 0; color: #777777; font-size: 13px; }
      .about-close { position: absolute; top: 12px; right: 12px; display: grid; width: 30px; height: 30px; place-items: center; margin: 0; padding: 0; border: 0; border-radius: 7px; color: #8a8a8a; background: transparent; font: inherit; font-size: 22px; line-height: 1; cursor: pointer; }
      .about-close:hover { color: #303030; background: #f0f0f0; }
      .about-close:focus-visible { outline: 2px solid #5d7eea; outline-offset: 2px; }
    </style>
  </head>
  <body>
    <main>
      <img src="${iconDataUrl}" alt="${safeAppName} logo" />
      <h1>${safeAppName}</h1>
      <p>版本 ${safeVersion}</p>
      <p>WorkBench AI 工作台</p>
    </main>
    <button class="about-close" type="button" aria-label="关闭" title="关闭" onclick="window.location.href='${ABOUT_CLOSE_URL}'">×</button>
  </body>
</html>`;
}

export async function showAboutWindow(
  parent: BrowserWindow | null,
  iconPath: string,
  appName: string,
  version: string,
): Promise<void> {
  if (!parent || parent.isDestroyed()) return;
  if (aboutWindow && !aboutWindow.isDestroyed()) {
    aboutWindow.show();
    aboutWindow.focus();
    return;
  }

  const iconData = await readFile(iconPath);
  const window = new BrowserWindow({
    width: 360,
    height: 330,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    closable: true,
    show: false,
    title: `关于 ${appName}`,
    parent,
    modal: true,
    icon: iconPath,
    backgroundColor: "#ffffff",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  aboutWindow = window;
  window.on("closed", () => {
    if (aboutWindow === window) aboutWindow = null;
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (url !== ABOUT_CLOSE_URL) return;
    event.preventDefault();
    window.close();
  });
  window.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.key !== "Escape") return;
    event.preventDefault();
    window.close();
  });
  await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildAboutPage(`data:image/png;base64,${iconData.toString("base64")}`, appName, version))}`);
  if (!window.isDestroyed()) window.show();
}
