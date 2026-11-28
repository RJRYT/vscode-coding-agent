import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type PropsWithChildren,
} from 'react';
import { useVSCode } from './VSCodeContext';
import { agentReducer, initialAgentState, type ContextOptions } from '../types/agent';

interface AgentContextValue {
  state: ReturnType<typeof useAgentState>['state'];
  dispatchMessage: (message: unknown) => void;
  post: (message: Record<string, unknown>) => void;
  setScreen: (screen: 'onboarding' | 'list' | 'chat' | 'settings') => void;
  setToast: (message: string, kind?: 'error' | 'success' | 'info') => void;
  contextOptions: () => ContextOptions;
  toggleContext: (kind: string) => void;
  rememberPrompt: (text: string, options: ContextOptions) => void;
  appendUser: (text: string) => void;
}

function useAgentState() {
  const [state, dispatch] = useReducer(agentReducer, initialAgentState);
  return { state, dispatch };
}
const AgentContext = createContext<AgentContextValue | null>(null);

export function AgentProvider({ children }: PropsWithChildren) {
  const { postMessage, getPersistedState, setPersistedState } = useVSCode();
  const { state, dispatch } = useAgentState();
  const didInitialize = useRef(false);
  const dispatchMessage = useCallback((message: unknown) => dispatch(message), []);
  const post = useCallback(
    (message: Record<string, unknown>) => postMessage(message),
    [postMessage]
  );
  const setScreen = useCallback((screen: 'onboarding' | 'list' | 'chat' | 'settings') => {
    dispatch({ type: '__screen', screen });
  }, []);
  const setToast = useCallback((message: string, kind: 'error' | 'success' | 'info' = 'info') => {
    dispatch({ type: '__toast', message, kind });
  }, []);
  const toggleContext = useCallback(
    (kind: string) => dispatch({ type: '__toggleContext', kind }),
    []
  );
  const rememberPrompt = useCallback(
    (text: string, options: ContextOptions) => dispatch({ type: '__lastPrompt', text, options }),
    []
  );
  const appendUser = useCallback((text: string) => dispatch({ type: '__appendUser', text }), []);
  const contextOptions = useCallback(() => {
    const options: ContextOptions = {};
    for (const source of state.contextSources)
      options[source.id] = state.selectedContexts.includes(source.id);
    for (const kind of ['activeEditor', 'selectedCode', 'problems'])
      options[kind] = state.selectedContexts.includes(kind);
    return options;
  }, [state.contextSources, state.selectedContexts]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => dispatch(event.data);
    window.addEventListener('message', onMessage);
    if (!didInitialize.current) {
      didInitialize.current = true;
      const persisted = getPersistedState<{ chatId?: string | null }>();
      post({ type: 'ready', chatId: persisted?.chatId || null });
    }
    const timeout = window.setTimeout(() => {
      dispatch({ type: '__bootTimeout' });
    }, 8000);
    return () => {
      window.removeEventListener('message', onMessage);
      window.clearTimeout(timeout);
    };
  }, [getPersistedState, post]);

  useEffect(() => {
    if (state.restored) setPersistedState({ chatId: state.currentChatId });
  }, [state.restored, state.currentChatId, setPersistedState]);

  const value = useMemo(
    () => ({
      state,
      dispatchMessage,
      post,
      setScreen,
      setToast,
      contextOptions,
      toggleContext,
      rememberPrompt,
      appendUser,
    }),
    [
      state,
      dispatchMessage,
      post,
      setScreen,
      setToast,
      contextOptions,
      toggleContext,
      rememberPrompt,
      appendUser,
    ]
  );
  return <AgentContext.Provider value={value}>{children}</AgentContext.Provider>;
}

export function useAgent() {
  const value = useContext(AgentContext);
  if (!value) throw new Error('useAgent must be used inside AgentProvider.');
  return value;
}
