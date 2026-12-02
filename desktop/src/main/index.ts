import { app, BrowserWindow, Menu, shell } from "electron";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { showAboutWindow } from "./about-window";
import { buildApplicationMenuTemplate } from "./application-menu";
import { registerExternalLinkHandlers } from "./external-links";
import { registerIpcHandlers, shutdownIpcResources } from "./ipc";

const currentDirectory = dirname(fileURLToPath(import.meta.url));
const iconPath = join(currentDirectory, "workbench-app-icon.png");

let mainWindow: BrowserWindow | null = null;
let unregister: (() => void) | null = null;
let quitting = false;

async function createWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1100,
    minHeight: 720,
    icon: iconPath,
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 18, y: 16 } }
      : {}),
    webPreferences: {
      preload: join(currentDirectory, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  unregister = registerIpcHandlers(mainWindow);
  registerExternalLinkHandlers(mainWindow.webContents, (url) => void shell.openExternal(url));
  const window = mainWindow;
  window.on("enter-full-screen", () => window.webContents.send("window:fullscreen", true));
  window.on("leave-full-screen", () => window.webContents.send("window:fullscreen", false));
  window.webContents.on("did-finish-load", () => {
    window.webContents.send("window:fullscreen", window.isFullScreen());
  });
  if (process.env.VITE_DEV_SERVER_URL) {
    await mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    await mainWindow.loadFile(join(currentDirectory, "../renderer/index.html"));
  }
}

app.whenReady().then(async () => {
  if (process.platform === "darwin" && existsSync(iconPath)) app.dock?.setIcon(iconPath);
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildApplicationMenuTemplate(process.platform, "WorkBench", {
    onAbout: () => void showAboutWindow(mainWindow, iconPath, "WorkBench", app.getVersion()),
  })));
  await createWindow();
  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length === 0) await createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", (event) => {
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  void shutdownIpcResources().finally(() => {
    unregister?.();
    unregister = null;
    app.quit();
  });
});
