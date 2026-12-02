import { createContext, useContext, type Dispatch, type ReactNode } from "react";

import type { AppState, Notice } from "./state";
import type { RendererEvent } from "./types";

export type NotifyFn = (kind: Notice["kind"], title: string, message: string) => void;

const StateContext = createContext<AppState | null>(null);
const DispatchContext = createContext<Dispatch<RendererEvent> | null>(null);
const NotifyContext = createContext<NotifyFn | null>(null);

export function AppProviders({ state, dispatch, notify, children }: {
  state: AppState;
  dispatch: Dispatch<RendererEvent>;
  notify: NotifyFn;
  children: ReactNode;
}) {
  return (
    <StateContext.Provider value={state}>
      <DispatchContext.Provider value={dispatch}>
        <NotifyContext.Provider value={notify}>{children}</NotifyContext.Provider>
      </DispatchContext.Provider>
    </StateContext.Provider>
  );
}

export function useAppState(): AppState {
  const state = useContext(StateContext);
  if (!state) throw new Error("AppState 未初始化");
  return state;
}

export function useDispatch(): Dispatch<RendererEvent> {
  const dispatch = useContext(DispatchContext);
  if (!dispatch) throw new Error("Dispatch 未初始化");
  return dispatch;
}

export function useNotify(): NotifyFn {
  const notify = useContext(NotifyContext);
  if (!notify) throw new Error("Notify 未初始化");
  return notify;
}
