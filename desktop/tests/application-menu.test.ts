import { describe, expect, it } from "vitest";

import { buildApplicationMenuTemplate } from "../src/main/application-menu";

describe("Electron 应用菜单", () => {
  it("Windows/Linux 菜单使用中文标签并保留原生操作", () => {
    const template = buildApplicationMenuTemplate("linux", "WorkBench");
    const fileMenu = template.find((item) => item.label === "文件");
    const editMenu = template.find((item) => item.label === "编辑");

    expect(template.map((item) => item.label)).toEqual(["文件", "编辑", "视图", "窗口", "帮助"]);
    expect(fileMenu?.submenu).toEqual([
      { label: "关闭窗口", role: "close" },
      { type: "separator" },
      { label: "退出 WorkBench", role: "quit" },
    ]);
    expect(editMenu?.submenu).toEqual(expect.arrayContaining([
      { label: "撤销", role: "undo" },
      { label: "复制", role: "copy" },
      { label: "全选", role: "selectAll" },
    ]));
  });

  it("macOS 菜单包含中文应用菜单", () => {
    const template = buildApplicationMenuTemplate("darwin", "WorkBench");
    const applicationMenu = template[0];

    expect(applicationMenu.label).toBe("WorkBench");
    expect(applicationMenu.submenu).toEqual(expect.arrayContaining([
      { label: "关于 WorkBench", role: "about" },
      { label: "隐藏 WorkBench", role: "hide" },
      { label: "退出 WorkBench", role: "quit" },
    ]));
    expect(template.slice(1).map((item) => item.label)).toEqual(["文件", "编辑", "视图", "窗口", "帮助"]);
  });

  it("支持使用自定义关于窗口替代 Electron 原生关于面板", () => {
    const onAbout = () => undefined;
    const template = buildApplicationMenuTemplate("darwin", "WorkBench", { onAbout });
    const applicationMenu = template[0];
    const submenu = Array.isArray(applicationMenu.submenu) ? applicationMenu.submenu : [];
    const aboutItem = submenu[0];

    expect(aboutItem).toMatchObject({ label: "关于 WorkBench" });
    expect(aboutItem).not.toHaveProperty("role");
    expect(aboutItem).toHaveProperty("click", onAbout);
  });
});
