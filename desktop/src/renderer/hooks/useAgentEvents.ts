import { useEffect, type Dispatch } from "react";

import type { RendererEvent } from "../types";

export function useAgentEvents(dispatch: Dispatch<RendererEvent>): void {
  useEffect(() => window.agentDesktop.onAgentEvent((event) => dispatch(event)), [dispatch]);
}
