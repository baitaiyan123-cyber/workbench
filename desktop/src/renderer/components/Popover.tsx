import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

type Placement = "below-end" | "below-center" | "above-start";

type Position = { top?: number; bottom?: number; left: number };

function computePosition(anchor: HTMLElement, placement: Placement, width: number, height: number): Position {
  const rect = anchor.getBoundingClientRect();
  const desiredLeft = placement === "below-end"
    ? rect.right - width
    : placement === "below-center"
      ? rect.left + rect.width / 2 - width / 2
      : rect.left;
  const left = Math.min(Math.max(8, desiredLeft), window.innerWidth - width - 8);
  if (placement === "above-start") {
    return { bottom: Math.max(8, window.innerHeight - rect.top + 8), left };
  }
  const top = rect.bottom + 6 + height > window.innerHeight ? Math.max(8, rect.top - height - 6) : rect.bottom + 6;
  return { top, left };
}

export function Popover({
  anchor,
  width,
  height = 0,
  placement,
  className,
  role,
  onClose,
  children,
}: {
  anchor: HTMLElement;
  width: number;
  height?: number;
  placement: Placement;
  className: string;
  role?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [position] = useState<Position>(() => computePosition(anchor, placement, width, height));

  useEffect(() => {
    const onDocumentClick = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (ref.current?.contains(target)) return;
      if (anchor.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("click", onDocumentClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("click", onDocumentClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [anchor, onClose]);

  return createPortal(
    <div ref={ref} className={className} role={role} style={{ ...position, width }}>
      {children}
    </div>,
    document.body,
  );
}
