import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { useDesktopActions } from "../actions";
import type { MarketSkillView, SkillView } from "../types";

export type SkillDetailTarget =
  | { kind: "installed"; skill: SkillView }
  | { kind: "market"; skill: MarketSkillView };

export function SkillDetailDialog({ target, onClose }: { target: SkillDetailTarget; onClose: () => void }) {
  const { getSkillContent, getMarketSkillContent } = useDesktopActions();
  const installed = target.kind === "installed";
  const skill = target.skill;
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setContent(null);
    const loadContent = target.kind === "installed" ? getSkillContent : getMarketSkillContent;
    loadContent(skill.slug)
      .then((result) => {
        if (!cancelled) setContent(result.content);
      })
      .catch(() => {
        if (!cancelled) setContent(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [getMarketSkillContent, getSkillContent, skill.slug, target.kind]);

  const downloads = target.kind === "market" ? target.skill.downloads : null;

  return createPortal(
    <div className="skill-detail-backdrop" onClick={onClose}>
      <div
        className="skill-detail"
        role="dialog"
        aria-modal="true"
        aria-label={skill.name}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="skill-detail-header">
          <span className="skill-avatar" aria-hidden="true">{skill.name.slice(0, 1)}</span>
          <div className="skill-detail-title">
            <h2>{skill.name}</h2>
            <p>{skill.description}</p>
          </div>
          <button className="skill-detail-close" type="button" aria-label="关闭技能详情" onClick={onClose}>×</button>
        </header>
        <div className="skill-detail-meta">
          <span>版本 {skill.version ?? "—"}</span>
          {downloads !== null ? <span>{downloads.toLocaleString("zh-CN")} 次下载</span> : null}
          <span>{installed ? "已安装" : "来自市场"}</span>
        </div>
        <div className="skill-detail-content-block">
          <div className="skill-detail-content-label">SKILL.md</div>
          <pre className="skill-detail-content">{loading ? "正在读取技能内容…" : content ?? "无法读取技能内容"}</pre>
        </div>
      </div>
    </div>,
    document.body,
  );
}
