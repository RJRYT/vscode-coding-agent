import * as child_process from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { AgentLogger } from './logger';

const execFileAsync = promisify(child_process.execFile);

export interface SearxngSearchParams {
  q: string;
  categories?: string | readonly string[];
  engines?: string | readonly string[];
  language?: string;
  page?: number;
  timeRange?: 'day' | 'week' | 'month' | 'year';
  safeSearch?: 0 | 1 | 2;
}

export interface SearxngClientLike {
  health(options?: { signal?: AbortSignal }): Promise<boolean>;
  search(
    params: SearxngSearchParams,
    options?: { signal?: AbortSignal }
  ): Promise<{
    results: Array<{
      title: string;
      url: string | null;
      content: string;
      engine: string;
      engines?: string[];
      publishedDate?: string | null;
    }>;
    answers?: Array<{ answer: string; url: string | null; engine: string }>;
    corrections?: string[];
    infoboxes?: Array<{ infobox: string; content?: string; engine: string }>;
    suggestions?: string[];
  }>;
}

export interface SearxngServerLike {
  readonly url: string;
  readonly port: number;
  readonly pid: number;
  readonly client: SearxngClientLike;
  readonly exited: Promise<number | null>;
  stop(graceMs?: number): Promise<void>;
}

export interface SearxngModuleLike {
  createClient(options: { baseUrl: string; timeoutMs?: number }): SearxngClientLike;
  resolveBinary(): Promise<string>;
  startServer(options?: {
    binaryPath?: string;
    port?: number;
    host?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    onOutput?: (chunk: string) => void;
  }): Promise<SearxngServerLike>;
}

export interface EnsureSearxngResult {
  url: string;
  port: number;
  status: 'already_running' | 'started';
}

export interface SearxngManagerDeps {
  loadModule?: () => Promise<SearxngModuleLike>;
  installPackage?: (storagePath: string, signal?: AbortSignal) => Promise<void>;
  checkHealthHttp?: (url: string, signal?: AbortSignal) => Promise<boolean>;
}

/**
 * Manages the local SearXNG server lifecycle for Web Search.
 * Uses the bundled/installed @searxng-js/searxng package when present, or
 * installs it on-demand into VS Code's globalStorageUri directory.
 */
export class SearxngManager {
  private server: SearxngServerLike | null = null;
  private startPromise: Promise<EnsureSearxngResult> | null = null;
  private activePort: number | null = null;
  private cachedModule: SearxngModuleLike | null = null;

  constructor(
    private readonly storagePath?: string,
    private readonly logger?: AgentLogger,
    private readonly deps: SearxngManagerDeps = {}
  ) {}

  get runningPort(): number | null {
    return this.server ? this.activePort : null;
  }

  get isStarting(): boolean {
    return this.startPromise !== null;
  }

  /** Checks whether a SearXNG instance is reachable at 127.0.0.1:<port>. */
  async checkHealth(port: number, signal?: AbortSignal): Promise<boolean> {
    const safePort = this.sanitizePort(port);
    const baseUrl = `http://127.0.0.1:${safePort}`;
    if (this.deps.checkHealthHttp) {
      return this.deps.checkHealthHttp(baseUrl, signal);
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3_000);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const response = await fetch(`${baseUrl}/healthz`, { signal: controller.signal });
      if (!response.ok) {
        this.logger?.write({
          level: 'warn',
          event: 'searxng.health_failed',
          details: { url: `${baseUrl}/healthz`, status: response.status },
        });
      }
      return response.ok;
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      const cause =
        error instanceof Error && error.cause instanceof Error
          ? error.cause.message
          : error instanceof Error && error.cause
            ? String(error.cause)
            : undefined;
      this.logger?.write({
        level: 'warn',
        event: 'searxng.health_error',
        details: {
          url: `${baseUrl}/healthz`,
          reason,
          ...(cause ? { cause } : {}),
        },
      });
      return false;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  private sanitizePort(port: number): number {
    // Port 10080 is on the WHATWG Fetch "bad port" blocklist (Amanda) and causes
    // undici/fetch() in Node.js to fail with "Error: bad port".
    if (port === 10080) {
      this.logger?.write({
        level: 'warn',
        event: 'searxng.port_remapped',
        details: { from: 10080, to: 7070, reason: 'Port 10080 is blocked by Node fetch (WHATWG bad port)' },
      });
      return 7070;
    }
    return port;
  }

  /**
   * Ensures SearXNG is installed, running on `port`, and verified via `/healthz`.
   * Concurrent calls share the same in-flight startup promise.
   */
  async ensureRunning(port: number, signal?: AbortSignal): Promise<EnsureSearxngResult> {
    if (this.startPromise) {
      return this.startPromise;
    }
    this.startPromise = this.doEnsureRunning(port, signal).finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async doEnsureRunning(rawPort: number, signal?: AbortSignal): Promise<EnsureSearxngResult> {
    const port = this.sanitizePort(rawPort);
    const targetUrl = `http://127.0.0.1:${port}`;

    // If a managed server is already running on a different port, stop it first.
    if (this.server && this.activePort !== port) {
      await this.stop();
    }

    // Reuse an already-healthy server on the requested port (managed or external).
    if (await this.checkHealth(port, signal)) {
      this.logger?.write({
        level: 'info',
        event: 'searxng.already_running',
        details: { port, url: targetUrl },
      });
      return { url: targetUrl, port, status: 'already_running' };
    }

    const mod = await this.resolveOrInstallModule(signal);
    const binaryPath = await mod.resolveBinary();

    this.logger?.write({
      level: 'info',
      event: 'searxng.starting',
      details: { port, binaryPath },
    });

    let server: SearxngServerLike;
    try {
      server = await mod.startServer({
        binaryPath,
        port,
        host: '127.0.0.1',
        timeoutMs: 60_000,
        signal,
        onOutput: (chunk) => {
          const text = chunk.trim();
          if (text) {
            this.logger?.write({
              level: 'info',
              event: 'searxng.output',
              details: { port, text: text.slice(0, 2000) },
            });
          }
        },
      });
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      const output =
        error && typeof error === 'object' && 'output' in error
          ? String((error as { output?: unknown }).output ?? '').slice(0, 4000)
          : undefined;
      this.logger?.write({
        level: 'error',
        event: 'searxng.start_failed',
        details: { port, binaryPath, reason, ...(output ? { output } : {}) },
      });
      throw error;
    }

    // Verify /healthz via the client before reporting ready.
    const healthy = await server.client.health({ signal });
    if (!healthy) {
      await server.stop().catch(() => undefined);
      const err = new Error(`SearXNG started on port ${port} but failed health verification.`);
      this.logger?.write({
        level: 'error',
        event: 'searxng.verify_failed',
        details: { port, reason: err.message },
      });
      throw err;
    }

    this.server = server;
    this.activePort = server.port;
    void server.exited.then((code) => {
      this.logger?.write({
        level: code === 0 || code === null ? 'info' : 'error',
        event: 'searxng.exited',
        details: { port: server.port, pid: server.pid, code },
      });
      if (this.server === server) {
        this.server = null;
        this.activePort = null;
      }
    });

    this.logger?.write({
      level: 'info',
      event: 'searxng.started',
      details: { port: server.port, pid: server.pid },
    });

    return { url: server.url, port: server.port, status: 'started' };
  }

  /** Executes a search query, auto-starting and verifying SearXNG if needed. */
  async search(
    port: number,
    params: SearxngSearchParams,
    signal?: AbortSignal
  ) {
    const { url } = await this.ensureRunning(port, signal);
    const mod = await this.resolveOrInstallModule(signal);
    const client = mod.createClient({ baseUrl: url, timeoutMs: 30_000 });
    return client.search(params, { signal });
  }

  /** Stops the managed SearXNG server if running. */
  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.activePort = null;
    if (!server) return;
    try {
      await server.stop();
      this.logger?.write({
        level: 'info',
        event: 'searxng.stopped',
        details: { pid: server.pid },
      });
    } catch (error: unknown) {
      this.logger?.write({
        level: 'warn',
        event: 'searxng.stop_failed',
        details: { reason: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  private async resolveOrInstallModule(signal?: AbortSignal): Promise<SearxngModuleLike> {
    if (this.cachedModule) {
      return this.cachedModule;
    }

    if (this.deps.loadModule) {
      const mod = await this.deps.loadModule();
      this.cachedModule = mod;
      return mod;
    }

    // 1. Try local/extension node_modules first (works in dev or bundled builds).
    try {
      const mod = (await import('@searxng-js/searxng')) as unknown as SearxngModuleLike;
      await mod.resolveBinary();
      this.cachedModule = mod;
      return mod;
    } catch {
      // Fall through to globalStorageUri lookup/install.
    }

    if (!this.storagePath) {
      throw new Error(
        '@searxng-js/searxng is not available and no extension storage path was provided.'
      );
    }

    // 2. Try already-installed copy in VS Code globalStorageUri.
    const storageEntry = path.join(
      this.storagePath,
      'node_modules',
      '@searxng-js',
      'searxng',
      'dist',
      'index.js'
    );
    const tryImportFromStorage = async (): Promise<SearxngModuleLike | null> => {
      try {
        await fs.access(storageEntry);
        const mod = (await import(pathToFileURL(storageEntry).href)) as unknown as SearxngModuleLike;
        await mod.resolveBinary();
        return mod;
      } catch {
        return null;
      }
    };

    const existing = await tryImportFromStorage();
    if (existing) {
      this.cachedModule = existing;
      return existing;
    }

    // 3. Install @searxng-js/searxng on-demand into globalStorageUri.
    this.logger?.write({
      level: 'info',
      event: 'searxng.installing',
      details: { storagePath: this.storagePath },
    });

    try {
      if (this.deps.installPackage) {
        await this.deps.installPackage(this.storagePath, signal);
      } else {
        await fs.mkdir(this.storagePath, { recursive: true });
        const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
        await execFileAsync(
          npmCmd,
          ['install', '--prefix', this.storagePath, '@searxng-js/searxng', '--no-save', '--no-audit', '--no-fund'],
          {
            timeout: 120_000,
            windowsHide: true,
            shell: process.platform === 'win32',
            signal,
          }
        );
      }
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger?.write({
        level: 'error',
        event: 'searxng.install_failed',
        details: { storagePath: this.storagePath, reason },
      });
      throw error;
    }

    const installed = await tryImportFromStorage();
    if (!installed) {
      const err = new Error('Failed to load @searxng-js/searxng after installation.');
      this.logger?.write({
        level: 'error',
        event: 'searxng.load_failed',
        details: { storagePath: this.storagePath, reason: err.message },
      });
      throw err;
    }
    this.logger?.write({
      level: 'info',
      event: 'searxng.installed',
      details: { storagePath: this.storagePath },
    });
    this.cachedModule = installed;
    return installed;
  }
}
