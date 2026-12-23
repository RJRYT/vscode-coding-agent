import { describe, expect, it, vi } from 'vitest';
import { SearxngManager, type SearxngModuleLike, type SearxngServerLike } from '../src/searxngManager';

function createMockServer(port: number, healthy = true): SearxngServerLike {
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    pid: 12345,
    client: {
      health: vi.fn(async () => healthy),
      search: vi.fn(async () => ({
        results: [{ title: 'Result', url: 'https://example.com', content: 'Snippet', engine: 'ddg' }],
      })),
    },
    exited: new Promise<number | null>(() => undefined),
    stop: vi.fn(async () => undefined),
  };
}

describe('SearxngManager', () => {
  it('reuses an already-healthy server without starting a new process', async () => {
    const startServer = vi.fn();
    const manager = new SearxngManager(undefined, undefined, {
      checkHealthHttp: vi.fn(async () => true),
      loadModule: vi.fn(async () => ({ startServer } as unknown as SearxngModuleLike)),
    });

    const res = await manager.ensureRunning(18080);
    expect(res).toEqual({ url: 'http://127.0.0.1:18080', port: 18080, status: 'already_running' });
    expect(startServer).not.toHaveBeenCalled();
  });

  it('auto-starts, verifies health, and deduplicates concurrent ensureRunning calls', async () => {
    const server = createMockServer(18080, true);
    const startServer = vi.fn(async () => server);
    const checkHealthHttp = vi.fn(async () => false);

    const manager = new SearxngManager(undefined, undefined, {
      checkHealthHttp,
      loadModule: vi.fn(async () => ({
        resolveBinary: vi.fn(async () => '/mock/searxng'),
        startServer,
        createClient: vi.fn(() => server.client),
      })),
    });

    const [a, b] = await Promise.all([manager.ensureRunning(18080), manager.ensureRunning(18080)]);
    expect(a).toEqual({ url: 'http://127.0.0.1:18080', port: 18080, status: 'started' });
    expect(b).toEqual(a);
    expect(startServer).toHaveBeenCalledTimes(1);
    expect(server.client.health).toHaveBeenCalledTimes(1);
    expect(manager.runningPort).toBe(18080);
  });

  it('remaps WHATWG bad port 10080 to 7070', async () => {
    const server = createMockServer(7070, true);
    const startServer = vi.fn(async () => server);
    const manager = new SearxngManager(undefined, undefined, {
      checkHealthHttp: vi.fn(async () => false),
      loadModule: vi.fn(async () => ({
        resolveBinary: vi.fn(async () => '/mock/searxng'),
        startServer,
        createClient: vi.fn(() => server.client),
      })),
    });

    const res = await manager.ensureRunning(10080);
    expect(res.port).toBe(7070);
    expect(startServer).toHaveBeenCalledWith(expect.objectContaining({ port: 7070 }));
  });

  it('stops the previous managed server when port changes and on stop()', async () => {
    const server1 = createMockServer(18080, true);
    const server2 = createMockServer(18081, true);
    const startServer = vi
      .fn()
      .mockResolvedValueOnce(server1)
      .mockResolvedValueOnce(server2);

    const manager = new SearxngManager(undefined, undefined, {
      checkHealthHttp: vi.fn(async () => false),
      loadModule: vi.fn(async () => ({
        resolveBinary: vi.fn(async () => '/mock/searxng'),
        startServer,
        createClient: vi.fn(() => server2.client),
      })),
    });

    await manager.ensureRunning(18080);
    await manager.ensureRunning(18081);
    expect(server1.stop).toHaveBeenCalledTimes(1);
    expect(manager.runningPort).toBe(18081);

    await manager.stop();
    expect(server2.stop).toHaveBeenCalledTimes(1);
    expect(manager.runningPort).toBeNull();
  });

  it('auto-starts and executes search queries', async () => {
    const server = createMockServer(18080, true);
    const manager = new SearxngManager(undefined, undefined, {
      checkHealthHttp: vi.fn(async () => false),
      loadModule: vi.fn(async () => ({
        resolveBinary: vi.fn(async () => '/mock/searxng'),
        startServer: vi.fn(async () => server),
        createClient: vi.fn(() => server.client),
      })),
    });

    const out = await manager.search(18080, { q: 'vitest' });
    expect(out.results).toHaveLength(1);
    expect(server.client.search).toHaveBeenCalledWith({ q: 'vitest' }, { signal: undefined });
  });
});
