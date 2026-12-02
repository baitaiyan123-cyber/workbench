import { useEffect, useState } from "react";

export function useFullscreen(): boolean {
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => window.agentDesktop.onFullscreenChange(setFullscreen), []);
  return fullscreen;
}
