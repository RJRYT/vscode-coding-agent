export type Screen = 'onboarding' | 'list' | 'chat' | 'settings';
export type ToolStatus =
  | 'running'
  | 'success'
  | 'rejected'
  | 'cancelled'
  | 'timeout'
  | 'invalid'
  | 'unsupported'
  | 'stale'
  | 'failed';
export type ApprovalAction = 'allow' | 'allowOnce' | 'cancel';

export interface ChatSummary {
  id: string;
  title: string;
  preview?: string;
  updatedAt: number;
  messageCount: number;
}

export interface ContextSource {
  id: string;
  label: string;
}
export interface ContextOptions {
  [kind: string]: boolean;
}
export interface AgentConfig {
  model?: string;
  baseUrl?: string;
  maxTokens?: number;
  maxToolRounds?: number;
  autoMode?: boolean;
  reasoning?: boolean;
  memoryEnabled?: boolean;
  autoSaveChats?: boolean;
  persona?: string;
  tone?: string;
  expertise?: string | string[];
  responseLanguage?: string;
  codeStyle?: string;
  [key: string]: unknown;
}

export interface UserMessageItem {
  id: string;
  kind: 'user';
  content: string;
}
export interface AssistantMessageItem {
  id: string;
  kind: 'assistant';
  content: string;
  reasoning: string;
  error?: string;
}
export interface ToolItem {
  id: string;
  kind: 'tool';
  name: string;
  args: Record<string, unknown>;
  result?: string;
  status: ToolStatus;
}
export interface ApprovalItem {
  id: string;
  kind: 'approval';
  title: string;
  summary?: string;
  path?: string;
  command?: string;
  diff?: string;
  approvalKind: 'file' | 'command' | string;
  state: 'pending' | 'allowed' | 'allowedOnce' | 'cancelled' | 'expired';
  decision?: string;
}
export interface EditProgressItem {
  id: string;
  kind: 'editProgress';
  message: string;
  stage?: string;
  current?: number;
  total?: number;
}
export type TimelineItem =
  UserMessageItem | AssistantMessageItem | ToolItem | ApprovalItem | EditProgressItem;

export interface AgentState {
  screen: Screen;
  ready: boolean;
  restored: boolean;
  bootError: string | null;
  hasApiKey: boolean;
  config: AgentConfig;
  chats: ChatSummary[];
  currentChatId: string | null;
  timeline: TimelineItem[];
  busy: boolean;
  status: string;
  contextSources: ContextSource[];
  selectedContexts: string[];
  contextPreview: { included: string[]; unavailable: string[]; details: string[] } | null;
  toast: { message: string; kind: 'error' | 'success' | 'info' } | null;
  lastPrompt: string;
  lastContextOptions: ContextOptions;
  chatsLoading: boolean;
  chatRefreshing: boolean;
}

export const initialAgentState: AgentState = {
  screen: 'chat',
  ready: false,
  restored: false,
  bootError: null,
  hasApiKey: false,
  config: {},
  chats: [],
  currentChatId: null,
  timeline: [],
  busy: false,
  status: 'Connecting to VS Code…',
  contextSources: [],
  selectedContexts: [],
  contextPreview: null,
  toast: null,
  lastPrompt: '',
  lastContextOptions: {},
  chatsLoading: true,
  chatRefreshing: false,
};

function findLastIndex<T>(items: T[], predicate: (item: T, index: number) => boolean): number {
  for (let index = items.length - 1; index >= 0; index -= 1)
    if (predicate(items[index], index)) return index;
  return -1;
}
const id = () => `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
export const friendlyToolName = (name: string) =>
  (
    ({
      list_workspace_files: 'Browsing project files',
      list_files: 'Browsing project files',
      read_file: 'Reading a file',
      read_files: 'Reading multiple files',
      get_active_editor_context: 'Inspecting active editor',
      search_workspace: 'Searching your workspace',
      propose_file_edit: 'Preparing a code change',
      create_folder: 'Creating a folder',
      delete_file: 'Deleting a file',
      delete_folder: 'Deleting a folder',
      move_path: 'Moving or renaming a path',
      git_manager: 'Running Git operation',
      run_terminal_command: 'Running a terminal command',
      get_diagnostics: 'Checking code diagnostics',
      search_web: 'Searching the web',
    }) as Record<string, string>
  )[name] || name.replace(/_/g, ' ');

function restoreTimeline(messages: any[]): TimelineItem[] {
  const result: TimelineItem[] = [];
  for (const message of messages || []) {
    if (message.role === 'user')
      result.push({ id: id(), kind: 'user', content: message.content || '' });
    if (message.role === 'assistant' && message.tool_calls?.length) {
      for (const call of message.tool_calls) {
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(call.function.arguments || '{}');
        } catch {
          /* invalid historic args */
        }
        const toolResult = (messages || []).find(
          (entry: any) => entry.role === 'tool' && entry.tool_call_id === call.id
        );
        const text = String(toolResult?.content || '');
        const status: ToolStatus = /rejected/i.test(text)
          ? 'rejected'
          : /cancelled/i.test(text)
            ? 'cancelled'
            : /invalid|Duplicate tool call|limit reached/i.test(text)
              ? 'invalid'
              : text.startsWith('Tool error:')
                ? 'failed'
                : toolResult
                  ? 'success'
                  : 'running';
        result.push({
          id: call.id || id(),
          kind: 'tool',
          name: call.function.name,
          args,
          result: toolResult?.content,
          status,
        });
      }
    }
    if (message.role === 'assistant' && message.content) {
      result.push({ id: id(), kind: 'assistant', content: message.content, reasoning: '' });
    }
  }
  return result;
}

export function agentReducer(state: AgentState, message: any): AgentState {
  if (!message || typeof message.type !== 'string') return state;
  switch (message.type) {
    case '__toggleContext': {
      const selected = state.selectedContexts.includes(message.kind)
        ? state.selectedContexts.filter((kind) => kind !== message.kind)
        : [...state.selectedContexts, message.kind];
      return { ...state, selectedContexts: selected };
    }
    case '__lastPrompt':
      return { ...state, lastPrompt: message.text, lastContextOptions: message.options };
    case '__appendUser':
      return {
        ...state,
        timeline: [...state.timeline, { id: id(), kind: 'user', content: message.text }],
      };
    case '__busy':
      return {
        ...state,
        busy: !!message.value,
        ...(message.status ? { status: message.status } : {}),
      };
    case '__screen':
      return { ...state, screen: message.screen };
    case '__navigate':
      return { ...state, screen: message.screen };
    case 'openNewChat':
      return { ...state, screen: 'chat' };
    case '__refreshChatsStart':
      return { ...state, chatsLoading: true };
    case '__refreshChatStart':
      return { ...state, chatRefreshing: true };
    case '__toastClear':
      return { ...state, toast: null };
    case '__toast':
      return { ...state, toast: { message: message.message, kind: message.kind || 'info' } };
    case '__bootTimeout':
      return state.ready
        ? state
        : { ...state, bootError: 'The panel did not finish loading. Try again.' };
    case 'ready':
      return {
        ...state,
        ready: true,
        bootError: null,
        hasApiKey: !!message.hasKey,
        config: message.config || {},
        chats: message.chats || [],
        contextSources: message.contextSources || [],
        chatsLoading: false,
        chatRefreshing: false,
        screen: message.hasKey ? (message.restoreChatId ? 'chat' : 'list') : 'onboarding',
        status: message.hasKey
          ? 'Ready · NVIDIA API key configured'
          : 'Add your NVIDIA API key in Settings',
      };
    case 'bootFailed':
      return { ...state, bootError: String(message.text || 'Unable to load the workspace.') };
    case 'status':
      return { ...state, status: String(message.text || '') };
    case 'keyState':
      return {
        ...state,
        hasApiKey: !!message.hasKey,
        status: String(message.text || ''),
        screen: message.hasKey
          ? state.screen === 'onboarding'
            ? 'list'
            : state.screen
          : 'onboarding',
      };
    case 'configUpdated':
      return { ...state, config: { ...state.config, ...(message.config || {}) } };
    case 'chatsUpdated':
      return {
        ...state,
        chatsLoading: false,
        chats: Array.isArray(message.chats) ? message.chats : [],
      };
    case 'assistantStart': {
      const timeline = [...state.timeline];
      // When not already busy, this is a new response round. Clear the
      // previous assistant's content so only one "Preparing response" bubble
      // shows instead of old text lingering next to the new loading state.
      // When already busy, reuse the existing pending assistant.
      if (!state.busy) {
        const lastIdx = findLastIndex(timeline, (item) => item.kind === 'assistant');
        if (lastIdx >= 0) {
          timeline[lastIdx] = {
            ...(timeline[lastIdx] as AssistantMessageItem),
            content: '',
            reasoning: '',
            error: undefined,
          } as AssistantMessageItem;
        } else {
          timeline.push({ id: id(), kind: 'assistant', content: '', reasoning: '' });
        }
      }
      return { ...state, timeline, busy: true, status: 'Thinking…' };
    }
    case 'assistantResume': {
      const timeline = [...state.timeline];
      const last = timeline.at(-1);
      // Only push a new empty assistant message when there isn't already one
      // pending (avoids stacking multiple "Preparing response" states).
      if (!last || last.kind !== 'assistant' || last.content.trim() || last.reasoning.trim()) {
        timeline.push({ id: id(), kind: 'assistant', content: '', reasoning: '' });
      }
      return { ...state, timeline, busy: true };
    }
    case 'userMessage':
      return state;
    case 'delta': {
      const timeline = [...state.timeline];
      let index = findLastIndex(timeline, (item) => item.kind === 'assistant');
      if (index < 0) {
        timeline.push({ id: id(), kind: 'assistant', content: '', reasoning: '' });
        index = timeline.length - 1;
      }
      const item = timeline[index] as AssistantMessageItem;
      timeline[index] = { ...item, content: item.content + String(message.text || '') };
      return { ...state, timeline, status: 'Generating response…' };
    }
    case 'reasoning':
    case 'reasoningDelta': {
      const timeline = [...state.timeline];
      let index = findLastIndex(timeline, (item) => item.kind === 'assistant');
      if (index < 0) {
        timeline.push({ id: id(), kind: 'assistant', content: '', reasoning: '' });
        index = timeline.length - 1;
      }
      const item = timeline[index] as AssistantMessageItem;
      timeline[index] = { ...item, reasoning: item.reasoning + String(message.text || '') };
      return {
        ...state,
        timeline,
        status: message.type === 'reasoningDelta' ? 'Thinking…' : state.status,
      };
    }
    case 'toolStart': {
      const cleaned = [...state.timeline];
      const last = cleaned.at(-1);
      if (last?.kind === 'assistant' && !last.content.trim() && !last.reasoning.trim())
        cleaned.pop();
      const args = message.args && typeof message.args === 'object' ? message.args : {};
      const name = String(message.name || 'tool');
      return {
        ...state,
        timeline: [
          ...cleaned,
          { id: String(message.id || id()), kind: 'tool', name, args, status: 'running' },
        ],
        status: `${friendlyToolName(name)}…`,
      };
    }
    case 'toolDone': {
      const timeline = [...state.timeline];
      let index = message.id
        ? timeline.findIndex((item) => item.kind === 'tool' && item.id === message.id)
        : -1;
      if (index < 0)
        index = findLastIndex(
          timeline,
          (item) =>
            item.kind === 'tool' &&
            (item as ToolItem).name === message.name &&
            (item as ToolItem).status === 'running'
        );
      if (index >= 0)
        timeline[index] = {
          ...(timeline[index] as ToolItem),
          result: String(message.result ?? ''),
          status: ([
            'success',
            'rejected',
            'cancelled',
            'timeout',
            'invalid',
            'unsupported',
            'stale',
          ].includes(message.status)
            ? message.status
            : 'failed') as ToolStatus,
        };
      return { ...state, timeline };
    }
    case 'approval': {
      const approval: ApprovalItem = {
        id: String(message.id),
        kind: 'approval',
        title: String(message.title || 'Permission required'),
        summary: message.summary,
        path: message.path,
        command: message.command,
        diff: message.diff,
        approvalKind: String(message.kind || 'command'),
        state: 'pending',
      };
      const exists = state.timeline.some(
        (item) => item.kind === 'approval' && item.id === approval.id
      );
      return {
        ...state,
        timeline: exists
          ? state.timeline.map((item) =>
              item.kind === 'approval' && item.id === approval.id ? approval : item
            )
          : [...state.timeline, approval],
        status: 'Waiting for your approval…',
      };
    }
    case 'approvalResolved':
      return {
        ...state,
        timeline: state.timeline.map((item) =>
          item.kind === 'approval' && item.id === message.id
            ? {
                ...item,
                state: message.approved
                  ? message.decision === 'allow'
                    ? 'allowed'
                    : 'allowedOnce'
                  : 'cancelled',
                decision: message.decision,
              }
            : item
        ),
        status: message.approved ? 'Permission granted · applying…' : 'Operation cancelled',
      };
    case 'approvalExpired':
    case 'approvalCancelled':
      return {
        ...state,
        timeline: state.timeline.map((item) =>
          item.kind === 'approval' && item.id === message.id ? { ...item, state: 'expired' } : item
        ),
        status: message.type === 'approvalExpired' ? 'Approval expired' : 'Request cancelled',
      };
    case 'editProgress': {
      const index = state.timeline.findIndex(
        (item) => item.kind === 'editProgress' && item.id === message.id
      );
      const progress: EditProgressItem = {
        id: String(message.id),
        kind: 'editProgress',
        message: String(message.message || 'Working…'),
        stage: message.stage,
        current: message.current,
        total: message.total,
      };
      const timeline = [...state.timeline];
      if (index >= 0) timeline[index] = progress;
      else timeline.push(progress);
      return {
        ...state,
        timeline,
        status:
          message.message ||
          (message.stage === 'failed' ? 'Edit needs attention' : 'Applying approved changes…'),
      };
    }
    case 'assistantDone':
      return { ...state, busy: false, status: 'Ready' };
    case 'assistantStopped':
      return {
        ...state,
        timeline: state.timeline.filter(
          (item) => !(item.kind === 'assistant' && !item.content.trim())
        ),
        busy: false,
        status: 'Stopped',
      };
    case 'busy':
      return { ...state, busy: !!message.value };
    case 'error': {
      const timeline = [...state.timeline];
      const index = findLastIndex(timeline, (item) => item.kind === 'assistant');
      const text = String(message.text || 'Something went wrong.');
      if (index >= 0)
        timeline[index] = { ...(timeline[index] as AssistantMessageItem), error: text };
      return {
        ...state,
        timeline,
        busy: false,
        status: index >= 0 ? 'Request failed · retry or edit your prompt' : text,
        toast: index < 0 ? { message: text, kind: 'error' } : state.toast,
      };
    }
    case 'chatCreated': {
      const chatId = String(message.id || '');
      const existing = state.chats.some((chat) => chat.id === chatId);
      const created: ChatSummary = {
        id: chatId,
        title: String(message.title || 'New chat'),
        preview: '',
        updatedAt: Date.now(),
        messageCount: 1,
      };
      return {
        ...state,
        restored: true,
        currentChatId: chatId || null,
        chats: chatId && !existing ? [created, ...state.chats] : state.chats,
      };
    }
    case 'chatTitleUpdated':
      return {
        ...state,
        chats: state.chats.map((chat) =>
          chat.id === message.id ? { ...chat, title: message.title } : chat
        ),
      };
    case 'chatLoaded':
      return {
        ...state,
        restored: true,
        chatRefreshing: false,
        currentChatId: message.id || null,
        timeline: restoreTimeline(message.messages || []),
        busy: !!message.busy,
        status: message.busy ? String(message.status || 'Working…') : 'Ready',
      };
    case 'chatSnapshot':
      return {
        ...state,
        restored: true,
        chatRefreshing: false,
        currentChatId: message.id || null,
        timeline:
          message.busy && state.currentChatId === (message.id || null)
            ? state.timeline
            : restoreTimeline(message.messages || []),
        busy: !!message.busy,
        status: message.busy ? String(message.status || state.status || 'Working…') : 'Ready',
      };
    case 'reset':
      return {
        ...state,
        restored: true,
        currentChatId: null,
        timeline: [],
        busy: false,
        status: 'New chat',
        chatRefreshing: false,
      };
    case 'contextPreview':
      return {
        ...state,
        contextPreview: {
          included: message.included || [],
          unavailable: message.unavailable || [],
          details: message.details || [],
        },
      };
    default:
      return state;
  }
}
