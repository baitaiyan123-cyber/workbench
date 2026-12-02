import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

export type AutoScroll = {
  containerRef: React.RefObject<HTMLElement | null>;
  handleScroll: () => void;
  follow: () => void;
  pause: () => void;
};

export function useAutoScroll(conversationId: string | null, watch: unknown[]): AutoScroll {
  const containerRef = useRef<HTMLElement | null>(null);
  const shouldFollowRef = useRef(true);
  const frameRef = useRef<number | null>(null);
  const programmaticRef = useRef<number | null>(null);

  const cancel = useCallback(() => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
    programmaticRef.current = null;
  }, []);

  const scrollToBottom = useCallback(() => {
    if (!shouldFollowRef.current) return;
    if (!containerRef.current) return;
    cancel();
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      if (!shouldFollowRef.current) return;
      const container = containerRef.current;
      if (!container) return;
      const bottom = Math.max(0, container.scrollHeight - container.clientHeight);
      programmaticRef.current = bottom;
      container.scrollTop = bottom;
    });
  }, [cancel]);

  const handleScroll = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    if (programmaticRef.current !== null && Math.abs(container.scrollTop - programmaticRef.current) <= 1) {
      programmaticRef.current = null;
      return;
    }
    programmaticRef.current = null;
    shouldFollowRef.current = false;
    cancel();
  }, [cancel]);

  const follow = useCallback(() => {
    cancel();
    shouldFollowRef.current = true;
    scrollToBottom();
  }, [cancel, scrollToBottom]);

  const pause = useCallback(() => {
    shouldFollowRef.current = false;
    cancel();
  }, [cancel]);

  useEffect(() => {
    cancel();
    shouldFollowRef.current = true;
    scrollToBottom();
    return cancel;
  }, [conversationId, cancel, scrollToBottom]);

  useLayoutEffect(() => {
    scrollToBottom();
  }, [...watch, scrollToBottom]);

  return { containerRef, handleScroll, follow, pause };
}
