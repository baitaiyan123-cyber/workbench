import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { CodePart } from "../src/renderer/components/message-parts/CodePart";

const openHtmlPreview = vi.fn();

beforeEach(() => {
  openHtmlPreview.mockClear();
  (window as unknown as { agentDesktop: { openHtmlPreview: typeof openHtmlPreview } }).agentDesktop = {
    openHtmlPreview,
  };
});

describe("CodePart html run", () => {
  test("shows run button only for html-like languages", () => {
    const { rerender } = render(<CodePart language="html" content="<p>hi</p>" />);
    expect(screen.getByTestId("part-code-run")).toHaveTextContent("运行");
    rerender(<CodePart language="JavaScript" content="1" />);
    expect(screen.queryByTestId("part-code-run")).toBeNull();
    rerender(<CodePart language="" content="plain" />);
    expect(screen.queryByTestId("part-code-run")).toBeNull();
    rerender(<CodePart language="htm" content="<p>hi</p>" />);
    expect(screen.getByTestId("part-code-run")).toBeInTheDocument();
    rerender(<CodePart language="HTML" content="<p>hi</p>" />);
    expect(screen.getByTestId("part-code-run")).toBeInTheDocument();
    expect(openHtmlPreview).not.toHaveBeenCalled();
  });

  test("passes raw content to openHtmlPreview", async () => {
    const content = '<div id="a">你好</div><script>1</script>';
    render(<CodePart language="html" content={content} />);
    await userEvent.click(screen.getByTestId("part-code-run"));
    expect(openHtmlPreview).toHaveBeenCalledTimes(1);
    expect(openHtmlPreview).toHaveBeenCalledWith(content);
  });

  test("opens preview window instead of inline iframe", async () => {
    render(<CodePart language="html" content="<p>hi</p>" />);
    expect(screen.queryByTestId("part-code-preview")).toBeNull();
    await userEvent.click(screen.getByTestId("part-code-run"));
    expect(screen.queryByTestId("part-code-preview")).toBeNull();
    expect(openHtmlPreview).toHaveBeenCalledWith("<p>hi</p>");
  });
});
