import { describe, expect, it } from "vitest";

import { buildPreviewDataUrl } from "../src/main/preview-window";

describe("HTML 预览 data URL", () => {
  it("round-trips raw html with quotes, script tags and chinese", () => {
    const html = '<div id="a">你好</div><script>console.log("<b>")</script>';
    const url = buildPreviewDataUrl(html);
    expect(url.startsWith("data:text/html;charset=utf-8,")).toBe(true);
    expect(decodeURIComponent(url.slice("data:text/html;charset=utf-8,".length))).toBe(html);
  });

  it("keeps the html as the whole document, unescaped", () => {
    const url = buildPreviewDataUrl("<p>x</p>");
    expect(decodeURIComponent(url.split(",").slice(1).join(","))).toBe("<p>x</p>");
  });
});
