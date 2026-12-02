import hljs from "highlight.js";
import { useState } from "react";

const isHtmlLanguage = (language: string) => {
  const lang = (language || "").toLowerCase();
  return lang === "html" || lang === "htm";
};

export function CodePart({ language, content }: { language: string; content: string }) {
  const [copied, setCopied] = useState(false);
  const highlighted = language && hljs.getLanguage(language)
    ? hljs.highlight(content, { language }).value
    : null;
  const showRun = isHtmlLanguage(language);

  const copy = async () => {
    await navigator.clipboard.writeText(content);
    setCopied(true);
  };

  return (
    <div className="part-code">
      <pre>
        {highlighted
          ? <code className={language} dangerouslySetInnerHTML={{ __html: highlighted }} />
          : <code className={language || undefined}>{content}</code>}
      </pre>
      {showRun && (
        <button
          type="button"
          className="part-code-run"
          data-testid="part-code-run"
          onClick={() => void window.agentDesktop.openHtmlPreview(content)}
        >
          运行
        </button>
      )}
      <button type="button" className="part-code-copy" onClick={copy}>
        {copied ? "已复制" : "复制"}
      </button>
    </div>
  );
}
