import type { MenuItemConstructorOptions } from "electron";

function separator(): MenuItemConstructorOptions {
  return { type: "separator" };
}

export type ApplicationMenuOptions = {
  onAbout?: () => void;
};

function aboutItem(appName: string, onAbout?: () => void): MenuItemConstructorOptions {
  return onAbout
    ? { label: `关于 ${appName}`, click: onAbout }
    : { label: `关于 ${appName}`, role: "about" };
}

function buildCommonMenus(appName: string, options: ApplicationMenuOptions): MenuItemConstructorOptions[] {
  return [
    {
      label: "文件",
      submenu: [
        { label: "关闭窗口", role: "close" },
        separator(),
        { label: `退出 ${appName}`, role: "quit" },
      ],
    },
    {
      label: "编辑",
      submenu: [
        { label: "撤销", role: "undo" },
        { label: "重做", role: "redo" },
        separator(),
        { label: "剪切", role: "cut" },
        { label: "复制", role: "copy" },
        { label: "粘贴", role: "paste" },
        { label: "删除", role: "delete" },
        separator(),
        { label: "全选", role: "selectAll" },
      ],
    },
    {
      label: "视图",
      submenu: [
        { label: "重新加载", role: "reload" },
        { label: "强制重新加载", role: "forceReload" },
        { label: "开发者工具", role: "toggleDevTools" },
        separator(),
        { label: "重置缩放", role: "resetZoom" },
        { label: "放大", role: "zoomIn" },
        { label: "缩小", role: "zoomOut" },
        separator(),
        { label: "全屏", role: "togglefullscreen" },
      ],
    },
    {
      label: "窗口",
      submenu: [
        { label: "最小化", role: "minimize" },
        { label: "缩放", role: "zoom" },
        { label: "关闭窗口", role: "close" },
      ],
    },
    {
      label: "帮助",
      submenu: [aboutItem(appName, options.onAbout)],
    },
  ];
}

export function buildApplicationMenuTemplate(
  platform: NodeJS.Platform,
  appName: string,
  options: ApplicationMenuOptions = {},
): MenuItemConstructorOptions[] {
  if (platform !== "darwin") return buildCommonMenus(appName, options);

  return [
    {
      label: appName,
      submenu: [
        aboutItem(appName, options.onAbout),
        separator(),
        { label: "服务", role: "services" },
        separator(),
        { label: `隐藏 ${appName}`, role: "hide" },
        { label: "隐藏其他", role: "hideOthers" },
        { label: "显示全部", role: "unhide" },
        separator(),
        { label: `退出 ${appName}`, role: "quit" },
      ],
    },
    ...buildCommonMenus(appName, options),
  ];
}
