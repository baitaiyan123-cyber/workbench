import { useState } from "react";

import { CaretDownIcon } from "./Icons";
import { Popover } from "./Popover";

export type SelectOption = { value: string; label: string };

export function Select({
  id,
  ariaLabel,
  value,
  options,
  onChange,
  placeholder = "请选择",
  className,
}: {
  id?: string;
  ariaLabel: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const selected = options.find((option) => option.value === value);
  const display = selected?.label ?? placeholder;

  return (
    <>
      <button
        id={id}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={anchor !== null}
        className={`select-trigger${className ? ` ${className}` : ""}`}
        onClick={(event) => {
          event.stopPropagation();
          setAnchor(anchor ? null : event.currentTarget);
        }}
      >
        <span className="select-trigger-label">{display}</span>
        <span className="select-trigger-caret"><CaretDownIcon /></span>
      </button>
      {anchor ? (
        <Popover
          anchor={anchor}
          width={Math.round(anchor.getBoundingClientRect().width)}
          height={Math.min(options.length, 7) * 34 + 14}
          placement="below-center"
          className="select-menu"
          role="listbox"
          onClose={() => setAnchor(null)}
        >
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={option.value === value}
              className="select-option"
              onClick={() => {
                onChange(option.value);
                setAnchor(null);
              }}
            >
              <span className="select-option-label">{option.label}</span>
              {option.value === value ? <span className="select-option-check" aria-hidden="true">✓</span> : null}
            </button>
          ))}
        </Popover>
      ) : null}
    </>
  );
}
