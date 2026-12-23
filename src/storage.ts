import * as vscode from 'vscode';
import { ChatData, ChatMemory, ChatSummary, MAX_CHATS, MAX_MEMORY_FACTS } from './config';

const STORAGE_KEY = 'nemotronAgent.chats';

export class ChatStore {
  private readonly context: vscode.ExtensionContext;
  private readonly cache = new Map<string, ChatData[]>();
  private readonly writes = new Map<string, Promise<void>>();

  constructor(context: vscode.ExtensionContext) {
    this.context = context;
  }

  private getChatsKey(workspaceId: string): string {
    return `${STORAGE_KEY}.${workspaceId}`;
  }

  private getWorkspaceId(): string | undefined {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders?.length) return undefined;
    // A sorted workspace-wide identity survives multi-root folder reordering.
    return folders
      .map((folder) => folder.uri.toString())
      .sort()
      .join('|');
  }

  private readChats(workspaceId: string): ChatData[] {
    const cached = this.cache.get(workspaceId);
    if (cached) return cached;
    const storageKey = this.getChatsKey(workspaceId);
    const normalizeChats = (value: unknown): ChatData[] =>
      Array.isArray(value)
        ? value.filter(
            (item): item is ChatData =>
              !!item &&
              typeof item === 'object' &&
              typeof (item as ChatData).id === 'string' &&
              Array.isArray((item as ChatData).messages)
          )
        : [];
    const stored = this.context.workspaceState.get<unknown>(storageKey, undefined);
    let loaded = normalizeChats(stored);

    // Migrate older releases that keyed multi-root history to only the first
    // folder. The sorted workspace identity remains stable if folder order changes.
    const folders = vscode.workspace.workspaceFolders ?? [];
    const migrationKey = `${storageKey}.legacyMigrationV1`;
    if (folders.length > 1 && !this.context.workspaceState.get<boolean>(migrationKey, false)) {
      const merged = new Map<string, ChatData>(loaded.map((chat) => [chat.id, chat]));
      for (const folder of folders) {
        const legacy = this.context.workspaceState.get<unknown>(
          `${STORAGE_KEY}.${folder.uri.toString()}`,
          []
        );
        for (const chat of normalizeChats(legacy))
          if (!merged.has(chat.id)) merged.set(chat.id, chat);
      }
      loaded = [...merged.values()].sort(
        (a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0)
      );
      if (loaded.length) this.persistChats(workspaceId, loaded);
      void Promise.resolve(this.context.workspaceState.update(migrationKey, true)).catch(
        () => undefined
      );
    }

    this.cache.set(workspaceId, loaded);
    return loaded;
  }

  private persistChats(workspaceId: string, chats: ChatData[]): void {
    const key = this.getChatsKey(workspaceId);
    const snapshot = chats.map((chat) => ({ ...chat, messages: [...chat.messages] }));
    const previous = this.writes.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(() => this.context.workspaceState.update(key, snapshot));
    this.writes.set(key, next);
    void next.catch(() => {
      if (this.writes.get(key) === next) this.writes.delete(key);
    });
  }

  async flush(): Promise<void> {
    await Promise.all([...this.writes.values()]);
  }

  listChats(): ChatSummary[] {
    const workspaceId = this.getWorkspaceId();
    if (!workspaceId) return [];
    const raw = this.readChats(workspaceId);
    return raw
      .map((c) => ({
        id: c.id,
        title: c.title,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        messageCount: c.messages.filter(
          (message) => message.role === 'user' || message.role === 'assistant'
        ).length,
        preview: c.messages
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .map((m) => m.content ?? '')
          .join(' ')
          .slice(0, 120),
      }))
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  }

  getChat(id: string): ChatData | undefined {
    const workspaceId = this.getWorkspaceId();
    if (!workspaceId) return undefined;
    const chats = this.readChats(workspaceId);
    return chats.find((c) => c.id === id);
  }

  saveChat(chat: ChatData): void {
    const workspaceId = this.getWorkspaceId();
    if (!workspaceId) return;
    const chats = this.readChats(workspaceId);
    const existing = chats.findIndex((c) => c.id === chat.id);
    if (existing >= 0) {
      chats[existing] = chat;
    } else {
      chats.unshift(chat);
      if (chats.length > MAX_CHATS) {
        chats.length = MAX_CHATS;
      }
    }
    this.cache.set(workspaceId, chats);
    this.persistChats(workspaceId, chats);
  }

  deleteChat(id: string): void {
    const workspaceId = this.getWorkspaceId();
    if (!workspaceId) return;
    const chats = this.readChats(workspaceId);
    const filtered = chats.filter((c) => c.id !== id);
    if (filtered.length !== chats.length) {
      this.cache.set(workspaceId, filtered);
      this.persistChats(workspaceId, filtered);
    }
  }

  getMemory(id: string): ChatMemory | undefined {
    const chat = this.getChat(id);
    return chat?.memory;
  }

  saveMemory(id: string, memory: ChatMemory): void {
    const chat = this.getChat(id);
    if (!chat) return;
    const facts = memory.facts.slice(0, MAX_MEMORY_FACTS);
    chat.memory = { facts, updatedAt: Date.now() };
    this.saveChat(chat);
  }

  addMemoryFact(id: string, fact: string): void {
    const memory = this.getMemory(id) ?? { facts: [], updatedAt: Date.now() };
    if (memory.facts.includes(fact)) return;
    memory.facts.unshift(fact);
    this.saveMemory(id, memory);
  }

  private getWorkspaceMemoryKey(workspaceId: string): string {
    return `${STORAGE_KEY}.memory.${workspaceId}`;
  }

  getWorkspaceMemory(): ChatMemory {
    const workspaceId = this.getWorkspaceId();
    if (!workspaceId) return { facts: [], updatedAt: 0 };
    const raw = this.context.workspaceState.get<unknown>(this.getWorkspaceMemoryKey(workspaceId));
    if (!raw || typeof raw !== 'object') return { facts: [], updatedAt: 0 };
    const record = raw as Partial<ChatMemory>;
    const facts = Array.isArray(record.facts)
      ? record.facts.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
      : [];
    return { facts: facts.slice(0, MAX_MEMORY_FACTS), updatedAt: Number(record.updatedAt) || 0 };
  }

  private saveWorkspaceMemory(memory: ChatMemory): void {
    const workspaceId = this.getWorkspaceId();
    if (!workspaceId) return;
    const payload: ChatMemory = {
      facts: memory.facts.slice(0, MAX_MEMORY_FACTS),
      updatedAt: Date.now(),
    };
    void Promise.resolve(
      this.context.workspaceState.update(this.getWorkspaceMemoryKey(workspaceId), payload)
    ).catch(() => undefined);
  }

  addWorkspaceMemoryFact(fact: string): boolean {
    const cleaned = fact.trim().replace(/\s+/g, ' ').slice(0, 400);
    if (!cleaned) return false;
    const memory = this.getWorkspaceMemory();
    if (memory.facts.some((f) => f.toLowerCase() === cleaned.toLowerCase())) return false;
    memory.facts.unshift(cleaned);
    this.saveWorkspaceMemory(memory);
    return true;
  }

  removeWorkspaceMemoryFact(target: string | number): boolean {
    const memory = this.getWorkspaceMemory();
    let next: string[];
    if (typeof target === 'number') {
      if (target < 0 || target >= memory.facts.length) return false;
      next = memory.facts.filter((_, idx) => idx !== target);
    } else {
      const needle = target.trim().toLowerCase();
      next = memory.facts.filter((f) => f.toLowerCase() !== needle);
      if (next.length === memory.facts.length) return false;
    }
    this.saveWorkspaceMemory({ facts: next, updatedAt: Date.now() });
    return true;
  }

  clearWorkspaceMemory(): void {
    this.saveWorkspaceMemory({ facts: [], updatedAt: Date.now() });
  }

  private getDraftsKey(workspaceId: string): string {
    return `${STORAGE_KEY}.drafts.${workspaceId}`;
  }

  getDraft(chatId?: string | null): string {
    const workspaceId = this.getWorkspaceId();
    if (!workspaceId) return '';
    const drafts = this.context.workspaceState.get<Record<string, string>>(
      this.getDraftsKey(workspaceId),
      {}
    );
    const key = chatId && chatId.trim() ? chatId : '__new__';
    return typeof drafts?.[key] === 'string' ? drafts[key] : '';
  }

  saveDraft(chatId: string | null | undefined, text: string): void {
    const workspaceId = this.getWorkspaceId();
    if (!workspaceId) return;
    const draftsKey = this.getDraftsKey(workspaceId);
    const current = {
      ...(this.context.workspaceState.get<Record<string, string>>(draftsKey, {}) ?? {}),
    };
    const key = chatId && chatId.trim() ? chatId : '__new__';
    if (!text.trim()) {
      if (!(key in current)) return;
      delete current[key];
    } else {
      current[key] = text.slice(0, 50_000);
    }
    const keys = Object.keys(current);
    if (keys.length > MAX_CHATS) {
      for (const oldKey of keys.slice(0, keys.length - MAX_CHATS)) {
        delete current[oldKey];
      }
    }
    void Promise.resolve(this.context.workspaceState.update(draftsKey, current)).catch(
      () => undefined
    );
  }

  generateId(): string {
    return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  generateTitle(firstUserMessage: string): string {
    const trimmed = firstUserMessage.trim().replace(/\s+/g, ' ');
    return trimmed.slice(0, 60) || 'New chat';
  }
}
