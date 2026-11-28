import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type PropsWithChildren,
} from 'react';
import type { VSCodeApi } from '../types';

interface VSCodeContextValue {
  api: VSCodeApi;
  postMessage: (message: Record<string, unknown>) => void;
  setPersistedState: (state: unknown) => void;
  getPersistedState: <T = unknown>() => T | undefined;
}

const Context = createContext<VSCodeContextValue | null>(null);

function acquireApi(): VSCodeApi {
  if (window.__nemotronVSCodeApi) return window.__nemotronVSCodeApi;
  if (typeof window.acquireVsCodeApi !== 'function') {
    throw new Error('This application must run inside a VS Code webview.');
  }
  const api = window.acquireVsCodeApi();
  window.__nemotronVSCodeApi = api;
  return api;
}

export function VSCodeProvider({ children }: PropsWithChildren) {
  const [api] = useState(acquireApi);
  const postMessage = useCallback(
    (message: Record<string, unknown>) => api.postMessage(message),
    [api]
  );
  const setPersistedState = useCallback(
    (state: unknown) => {
      api.setState(state);
    },
    [api]
  );
  const getPersistedState = useCallback(<T,>() => api.getState<T>(), [api]);
  const value = useMemo(
    () => ({ api, postMessage, setPersistedState, getPersistedState }),
    [api, postMessage, setPersistedState, getPersistedState]
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useVSCode(): VSCodeContextValue {
  const value = useContext(Context);
  if (!value) throw new Error('useVSCode must be used inside VSCodeProvider.');
  return value;
}
