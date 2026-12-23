import type { ApprovalPayload } from './config';
import type { ApprovalDecision } from './tools';

/** Runtime-validated message envelope received from the untrusted webview. */
export interface WebviewMessage extends Record<string, unknown> {
  type: string;
  id?: unknown;
  text?: unknown;
  chatId?: unknown;
  contextOptions?: unknown;
  title?: unknown;
  enabled?: unknown;
  model?: unknown;
  baseUrl?: unknown;
  maxTokens?: unknown;
  maxToolRounds?: unknown;
  autoSaveChats?: unknown;
  persona?: unknown;
  tone?: unknown;
  expertise?: unknown;
  responseLanguage?: unknown;
  codeStyle?: unknown;
}

export interface PendingApproval {
  resolve: (decision: ApprovalDecision) => void;
  timeout: NodeJS.Timeout;
  payload: ApprovalPayload;
  signal?: AbortSignal;
  onAbort?: () => void;
}

const DANGEROUS_KEYS = ['__proto__', 'constructor', 'prototype'] as const;

export function isWebviewMessage(value: unknown): value is WebviewMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  for (const key of DANGEROUS_KEYS) {
    if (Object.prototype.hasOwnProperty.call(value, key)) return false;
  }
  const type = (value as Record<string, unknown>).type;
  return typeof type === 'string' && type.length > 0 && type.length <= 64;
}
