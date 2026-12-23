import { describe, expect, it } from 'vitest';
import { agentReducer, initialAgentState } from '../src/types/agent';

describe('React webview agent reducer', () => {
  it('preserves the optimistic user message when the host creates a new chat', () => {
    let state = agentReducer(initialAgentState, { type: 'ready', hasKey: true, chats: [] });
    state = agentReducer(state, { type: '__appendUser', text: 'Implement a feature' });
    state = agentReducer(state, { type: 'chatCreated', id: 'chat-1', title: 'Implement a feature' });

    expect(state.currentChatId).toBe('chat-1');
    expect(state.timeline).toHaveLength(1);
    expect(state.timeline[0]).toMatchObject({ kind: 'user', content: 'Implement a feature' });
    expect(state.restored).toBe(true);
  });

  it('handles streamed assistant text and tool lifecycle events', () => {
    let state = agentReducer(initialAgentState, { type: 'assistantStart' });
    state = agentReducer(state, { type: 'delta', text: 'Inspecting ' });
    state = agentReducer(state, { type: 'delta', text: 'the workspace.' });
    state = agentReducer(state, { type: 'toolStart', id: 'tool-1', name: 'search_workspace', args: { query: 'components' } });
    state = agentReducer(state, { type: 'toolDone', id: 'tool-1', name: 'search_workspace', status: 'success', result: 'Found 3 files' });

    expect(state.timeline.find((item) => item.kind === 'assistant')).toMatchObject({ content: 'Inspecting the workspace.' });
    expect(state.timeline.find((item) => item.kind === 'tool')).toMatchObject({ status: 'success', result: 'Found 3 files' });
  });

  it('tracks approval decisions and edit progress', () => {
    let state = agentReducer(initialAgentState, { type: 'approval', id: 'approval-1', kind: 'command', title: 'Run tests', command: 'npm test' });
    state = agentReducer(state, { type: 'approvalResolved', id: 'approval-1', approved: true, decision: 'allowOnce' });
    state = agentReducer(state, { type: 'editProgress', id: 'edit-1', stage: 'applying', message: 'Applying patch', current: 1, total: 2 });

    expect(state.timeline.find((item) => item.kind === 'approval')).toMatchObject({ state: 'allowedOnce' });
    expect(state.timeline.find((item) => item.kind === 'editProgress')).toMatchObject({ message: 'Applying patch', current: 1, total: 2 });
  });

  it('restores persisted chat messages and exposes recoverable errors', () => {
    let state = agentReducer(initialAgentState, { type: 'chatLoaded', id: 'chat-2', busy: false, messages: [
      { role: 'user', content: 'Fix the bug' },
      { role: 'assistant', content: 'I found the issue.' },
    ] });
    state = agentReducer(state, { type: 'error', text: 'The request failed.' });

    expect(state.currentChatId).toBe('chat-2');
    expect(state.timeline[0]).toMatchObject({ kind: 'user', content: 'Fix the bug' });
    expect(state.timeline[1]).toMatchObject({ kind: 'assistant', error: 'The request failed.' });
    expect(state.busy).toBe(false);
  });
  it('keeps live streamed content and reasoning when a read-only refresh arrives during generation', () => {
    let state = agentReducer(initialAgentState, { type: 'chatLoaded', id: 'chat-live', busy: true, messages: [] });
    state = agentReducer(state, { type: 'assistantStart' });
    state = agentReducer(state, { type: 'reasoningDelta', text: 'Inspecting the project…' });
    state = agentReducer(state, { type: 'delta', text: 'I found the issue.' });
    const before = state.timeline;
    state = agentReducer(state, { type: 'chatSnapshot', id: 'chat-live', busy: true, messages: [{ role: 'user', content: 'old persisted snapshot' }] });

    expect(state.timeline).toBe(before);
    expect(state.timeline.find((item) => item.kind === 'assistant')).toMatchObject({ content: 'I found the issue.', reasoning: 'Inspecting the project…' });
    expect(state.busy).toBe(true);
  });

  it('does not duplicate pending approval cards when a chat snapshot is refreshed', () => {
    let state = agentReducer(initialAgentState, { type: 'approval', id: 'approval-live', kind: 'command', title: 'Run tests', command: 'npm test' });
    state = agentReducer(state, { type: 'approval', id: 'approval-live', kind: 'command', title: 'Run tests', command: 'npm test' });
    expect(state.timeline.filter((item) => item.kind === 'approval')).toHaveLength(1);
  });

  it('keeps the chat-list screen visible while background streaming continues', () => {
    let state = agentReducer(initialAgentState, { type: 'ready', hasKey: true, chats: [] });
    state = agentReducer(state, { type: 'chatCreated', id: 'chat-background', title: 'Background task' });
    state = agentReducer(state, { type: '__navigate', screen: 'list' });
    state = agentReducer(state, { type: 'assistantStart' });
    state = agentReducer(state, { type: 'reasoningDelta', text: 'Working through the task…' });

    expect(state.screen).toBe('list');
    expect(state.busy).toBe(true);
    expect(state.status).toBe('Thinking…');
    expect(state.chats[0]).toMatchObject({ id: 'chat-background', title: 'Background task' });
  });

  it('does not mark restored file reads containing "rejected" or "cancelled" in source text as failed', () => {
    const state = agentReducer(initialAgentState, {
      type: 'chatLoaded',
      id: 'chat-restore',
      busy: false,
      messages: [
        { role: 'user', content: 'Read tools.ts' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'read_file', arguments: '{"path":"src/tools.ts"}' } }],
        },
        {
          role: 'tool',
          tool_call_id: 'call-1',
          content: "--- src/tools.ts ---\nstatus?: 'success' | 'rejected' | 'cancelled' | 'invalid';",
        },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'call-2', type: 'function', function: { name: 'run_terminal_command', arguments: '{"command":"rm -rf"}' } }],
        },
        {
          role: 'tool',
          tool_call_id: 'call-2',
          content: 'User cancelled the terminal command.',
        },
      ],
    });

    const tools = state.timeline.filter((item) => item.kind === 'tool');
    expect(tools[0]).toMatchObject({ name: 'read_file', status: 'success' });
    expect(tools[1]).toMatchObject({ name: 'run_terminal_command', status: 'cancelled' });
  });

});
