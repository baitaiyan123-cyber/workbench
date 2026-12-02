import { useState } from "react";

import { useDesktopActions } from "../actions";
import { useAppState } from "../store";
import type { SkillView } from "../types";
import { CaretDownIcon } from "./Icons";
import { Popover } from "./Popover";
import { SkillDetailDialog } from "./SkillDetailDialog";

export function SkillPicker() {
  const { skills, skillSlugs } = useAppState();
  const actions = useDesktopActions();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [detail, setDetail] = useState<SkillView | null>(null);
  const enabledSkills = skills.filter((skill) => skill.enabled);
  const label = skillSlugs.length > 0 ? `已选择 ${skillSlugs.length} 个技能` : "选择技能";

  return (
    <>
      <button
        className={`skill-picker${skillSlugs.length > 0 ? " active" : ""}`}
        id="skill-picker"
        type="button"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        aria-label={label}
        title="选择当前会话使用的技能"
        onClick={(event) => {
          event.stopPropagation();
          if (anchor) {
            setAnchor(null);
            return;
          }
          setAnchor(event.currentTarget);
        }}
      >
        <span className="skill-picker-icon" aria-hidden="true">✦</span>
        <span className="skill-picker-name">{label}</span>
        <span className="skill-picker-caret"><CaretDownIcon /></span>
      </button>
      {anchor ? (
        <Popover anchor={anchor} width={280} placement="above-start" className="skill-menu" role="menu" onClose={() => setAnchor(null)}>
          {enabledSkills.map((skill) => (
            <div className="skill-menu-row" key={skill.slug}>
              <button
                className="skill-menu-item"
                type="button"
                role="menuitem"
                onClick={() => {
                  setAnchor(null);
                  setDetail(skill);
                }}
              >
                <span className="skill-menu-name">{skill.name}</span>
                <span className="skill-menu-desc">{skill.description}</span>
              </button>
              <button
                className={`skill-switch${skillSlugs.includes(skill.slug) ? " on" : ""}`}
                type="button"
                role="switch"
                aria-checked={skillSlugs.includes(skill.slug)}
                aria-label={`${skill.name} 会话使用开关`}
                onClick={() => { void actions.toggleConversationSkill(skill.slug); }}
              >
                <span className="skill-switch-knob" />
              </button>
            </div>
          ))}
          {enabledSkills.length === 0 ? (
            <div className="skill-menu-empty">尚未启用技能，请到「技能管理」启用</div>
          ) : null}
        </Popover>
      ) : null}
      {detail ? <SkillDetailDialog target={{ kind: "installed", skill: detail }} onClose={() => setDetail(null)} /> : null}
    </>
  );
}
