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
  navigate: (screen: 'onboarding' | 'list' | 'chat' | 'settings') => void;
  goBack: () => void;
  refreshCurrentView: () => void;
  setToast: (message: string, kind?: 'error' | 'success' | 'info') => void;
  contextOptions: () => ContextOptions;
  toggleContext: (kind: string) => void;
  toggleFileContext: (path: string) => void;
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
  const history = useRef<Array<'onboarding' | 'list' | 'chat' | 'settings'>>([]);
  const dispatchMessage = useCallback((message: unknown) => dispatch(message), []);
  const post = useCallback(
    (message: Record<string, unknown>) => postMessage(message),
    [postMessage]
  );
  const navigate = useCallback(
    (screen: 'onboarding' | 'list' | 'chat' | 'settings') => {
      if (screen !== state.screen) history.current.push(state.screen);
      dispatch({ type: '__navigate', screen });
    },
    [state.screen]
  );
  const goBack = useCallback(() => {
    const previous = history.current.pop();
    dispatch({ type: '__screen', screen: previous || 'list' });
  }, []);
  const refreshCurrentView = useCallback(() => {
    if (state.screen === 'list') {
      dispatch({ type: '__refreshChatsStart' });
      post({ type: 'refreshChats' });
    } else if (state.screen === 'chat') {
      dispatch({ type: '__refreshChatStart' });
      post({ type: 'refreshCurrentChat' });
    } else post({ type: 'refreshSettings' });
  }, [state.screen, post]);
  const setToast = useCallback((message: string, kind: 'error' | 'success' | 'info' = 'info') => {
    dispatch({ type: '__toast', message, kind });
  }, []);
  const toggleContext = useCallback(
    (kind: string) => dispatch({ type: '__toggleContext', kind }),
    []
  );
  const toggleFileContext = useCallback(
    (path: string) => dispatch({ type: '__toggleFileContext', path }),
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
    for (const kind of [
      'activeEditor',
      'selectedCode',
      'problems',
      'openTabs',
      'gitChanges',
      'terminalOutput',
    ])
      options[kind] = state.selectedContexts.includes(kind);
    if (state.attachedFiles.length) options.files = state.attachedFiles;
    return options;
  }, [state.contextSources, state.selectedContexts, state.attachedFiles]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      dispatch(event.data);
      // Editor context menu injected a prompt: insert it into the composer after render.
      if (event.data?.type === 'editorSelection' && typeof event.data.text === 'string') {
        const text = event.data.text;
        requestAnimationFrame(() => {
          window.dispatchEvent(new CustomEvent('nemotron:restorePrompt', { detail: text }));
        });
      }
    };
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
      navigate,
      goBack,
      refreshCurrentView,
      setToast,
      contextOptions,
      toggleContext,
      toggleFileContext,
      rememberPrompt,
      appendUser,
    }),
    [
      state,
      dispatchMessage,
      post,
      navigate,
      goBack,
      refreshCurrentView,
      setToast,
      contextOptions,
      toggleContext,
      toggleFileContext,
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
