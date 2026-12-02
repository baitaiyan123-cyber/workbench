import type { AutoScroll } from "../hooks/useAutoScroll";
import { ChatTranscript } from "./ChatTranscript";

export function ChatPanel({ autoScroll }: { autoScroll: AutoScroll }) {
  return (
    <section className="chat" id="chat" ref={autoScroll.containerRef} onScroll={autoScroll.handleScroll}>
      <ChatTranscript />
    </section>
  );
}
