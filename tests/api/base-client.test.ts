/**
 * Tests for the BaseClient — wraps global fetch with timeout / auth /
 * error normalization / debug redaction.
 *
 * Strategy:
 *   - Mock the credential layer so resolveCredentials() returns a fake
 *     bearer token (or null) deterministically.
 *   - Stub global fetch via mockFetch() to drive every HTTP path.
 *   - Use the *.test.qianwenai.com mock domain across the suite.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getEventListeners } from 'node:events';
import { mockFetch, type MockFetch } from '../helpers/http-mock.js';
import { createAbortListenerScope } from '../../src/utils/abort-listeners.js';

// ── Hoisted mocks ────────────────────────────────────────────────────
// resolveCredentials must be mockable per-test; the default returns a
// bearer token so the 'required' branch succeeds without further setup.

const credentialState: { value: { access_token: string } | null } = {
  value: {
    access_token: 'fake-bearer-token-1234567890ABCDEF',
  },
};

vi.mock('../../src/auth/credentials.js', async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return {
    ...actual,
    resolveCredentials: vi.fn(() => credentialState.value),
  };
});

import {
  createBaseClient,
  isResponseParseError,
  RequestTimeoutError,
} from '../../src/api/base-client.js';

const URL_OK = 'https://api.test.qianwenai.com/data/v2/api.json';

let active: MockFetch | null = null;

beforeEach(() => {
  credentialState.value = {
    access_token: 'fake-bearer-token-1234567890ABCDEF',
  };
});

afterEach(() => {
  if (active) {
    active.restore();
    active = null;
  }
});

// ────────────────────────────────────────────────────────────────────
// Headers, body, default method
// ────────────────────────────────────────────────────────────────────

describe('BaseClient.request — request building', () => {
  it('uses POST by default and forwards body verbatim', async () => {
    active = mockFetch({ 'api.test.qianwenai.com': { code: '200' } });
    const client = createBaseClient();
    await client.request({ url: URL_OK, body: '{"product":"x"}' });

    expect(active.calls).toHaveLength(1);
    expect(active.calls[0]?.method).toBe('POST');
    expect(active.calls[0]?.body).toBe('{"product":"x"}');
  });

  it('attaches a User-Agent header from site.userAgentPrefix', async () => {
    active = mockFetch({ 'api.test.qianwenai.com': { code: '200' } });
    const client = createBaseClient();
    await client.request({ url: URL_OK });

    const ua = active.calls[0]?.headers['User-Agent'];
    expect(ua).toBeTruthy();
    expect(ua).toMatch(/\/\d/); // "<prefix>/<version>" shape
  });

  it('merges caller-supplied headers without dropping User-Agent', async () => {
    active = mockFetch({ 'api.test.qianwenai.com': { code: '200' } });
    const client = createBaseClient();
    await client.request({
      url: URL_OK,
      headers: { 'Content-Type': 'application/json', 'X-Trace-Id': 'abc-123' },
    });
    expect(active.calls[0]?.headers['Content-Type']).toBe('application/json');
    expect(active.calls[0]?.headers['X-Trace-Id']).toBe('abc-123');
    expect(active.calls[0]?.headers['User-Agent']).toBeTruthy();
  });

  it('forwards a custom HTTP method when specified', async () => {
    active = mockFetch({ 'api.test.qianwenai.com': { code: '200' } });
    const client = createBaseClient();
    await client.request({ url: URL_OK, method: 'PUT' });
    expect(active.calls[0]?.method).toBe('PUT');
  });

  it('calls onRequestStart exactly once immediately before fetch', async () => {
    active = mockFetch({ 'api.test.qianwenai.com': { code: '200' } });
    const onRequestStart = vi.fn(() => expect(active?.calls).toHaveLength(0));
    await createBaseClient().request({ url: URL_OK, onRequestStart });
    expect(onRequestStart).toHaveBeenCalledOnce();
    expect(active.calls).toHaveLength(1);
  });
});

// ────────────────────────────────────────────────────────────────────
// authMode
// ────────────────────────────────────────────────────────────────────

describe('BaseClient.request — authMode', () => {
  it('omits Authorization in the default (none) mode', async () => {
    active = mockFetch({ 'api.test.qianwenai.com': { code: '200' } });
    const client = createBaseClient();
    await client.request({ url: URL_OK });
    expect(active.calls[0]?.headers.Authorization).toBeUndefined();
  });

  it('attaches Bearer token when authMode=required and creds exist', async () => {
    active = mockFetch({ 'api.test.qianwenai.com': { code: '200' } });
    const client = createBaseClient();
    await client.request({ url: URL_OK, authMode: 'required' });
    expect(active.calls[0]?.headers.Authorization).toBe(
      'Bearer fake-bearer-token-1234567890ABCDEF',
    );
  });

  it('throws "Not authenticated" when authMode=required and creds are missing', async () => {
    credentialState.value = null;
    active = mockFetch({ 'api.test.qianwenai.com': { code: '200' } });
    const client = createBaseClient();
    await expect(client.request({ url: URL_OK, authMode: 'required' })).rejects.toThrow(
      /Not authenticated/,
    );
    // No fetch should have been issued because the auth check fails first.
    expect(active.calls).toHaveLength(0);
  });

  it('does not call onRequestStart when authentication fails before fetch', async () => {
    credentialState.value = null;
    active = mockFetch({ 'api.test.qianwenai.com': { code: '200' } });
    const onRequestStart = vi.fn();
    await expect(
      createBaseClient().request({ url: URL_OK, authMode: 'required', onRequestStart }),
    ).rejects.toThrow(/Not authenticated/);
    expect(onRequestStart).not.toHaveBeenCalled();
    expect(active.calls).toHaveLength(0);
  });

  it('attaches Bearer when authMode=optional and creds exist', async () => {
    active = mockFetch({ 'api.test.qianwenai.com': { code: '200' } });
    const client = createBaseClient();
    await client.request({ url: URL_OK, authMode: 'optional' });
    expect(active.calls[0]?.headers.Authorization).toMatch(/^Bearer /);
  });

  it('omits Authorization silently when authMode=optional and creds are missing', async () => {
    credentialState.value = null;
    active = mockFetch({ 'api.test.qianwenai.com': { code: '200' } });
    const client = createBaseClient();
    await client.request({ url: URL_OK, authMode: 'optional' });
    expect(active.calls).toHaveLength(1);
    expect(active.calls[0]?.headers.Authorization).toBeUndefined();
  });
});

// ────────────────────────────────────────────────────────────────────
// Response parsing
// ────────────────────────────────────────────────────────────────────

describe('BaseClient.request — response parsing', () => {
  it('returns the parsed JSON body on a 2xx response', async () => {
    active = mockFetch({ 'api.test.qianwenai.com': { code: '200', data: { ok: true } } });
    const client = createBaseClient();
    const out = await client.request<{ code: string; data: { ok: boolean } }>({
      url: URL_OK,
    });
    expect(out).toEqual({ code: '200', data: { ok: true } });
  });

  it('preserves the dedicated error marker when a successful HTTP response has invalid JSON', async () => {
    const previous = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      Promise.resolve(
        new Response('{invalid-json', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    ) as unknown as typeof fetch;
    try {
      const error = await createBaseClient()
        .request({ url: URL_OK })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      expect(isResponseParseError(error)).toBe(true);
    } finally {
      globalThis.fetch = previous;
    }
  });
});

// ────────────────────────────────────────────────────────────────────
// Error normalization
// ────────────────────────────────────────────────────────────────────

describe('BaseClient.request — error normalization', () => {
  it('throws a "HTTP <status>:" error on non-2xx responses', async () => {
    active = mockFetch({
      'api.test.qianwenai.com': {
        body: { error: 'denied' },
        init: { status: 403, statusText: 'Forbidden' },
      },
    });
    const client = createBaseClient();
    await expect(client.request({ url: URL_OK })).rejects.toThrow(/^HTTP 403: Forbidden/);
  });

  it('truncates large response bodies in the HTTP error message', async () => {
    const big = 'x'.repeat(800);
    active = mockFetch({
      'api.test.qianwenai.com': { body: big, init: { status: 500, statusText: 'Server Error' } },
    });
    const client = createBaseClient();
    let err: Error | undefined;
    try {
      await client.request({ url: URL_OK });
    } catch (e) {
      err = e as Error;
    }
    expect(err).toBeDefined();
    // Body section should be truncated with "...(truncated)" suffix.
    expect(err!.message).toMatch(/\.\.\.\(truncated\)/);
  });

  it('wraps network-layer failures with the legacy "Network request failed:" prefix', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    try {
      const client = createBaseClient();
      await expect(client.request({ url: URL_OK })).rejects.toThrow(
        /^Network request failed: ECONNREFUSED/,
      );
    } finally {
      globalThis.fetch = original;
    }
  });

  it('normalizes timeout errors to "Request timeout after Ns"', async () => {
    // Simulate a fetch that respects AbortSignal.
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async (_url: string | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const e = new Error('aborted');
            e.name = 'AbortError';
            reject(e);
          });
        }),
    ) as unknown as typeof fetch;
    try {
      const client = createBaseClient({ timeout: 50 });
      const error = await client.request({ url: URL_OK }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(RequestTimeoutError);
      expect(error).toMatchObject({ name: 'RequestTimeoutError', timeoutMs: 50 });
      expect((error as Error).message).toMatch(/Request timeout after/);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('preserves caller cancellation as AbortError instead of reporting a request timeout', async () => {
    const previous = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async (_url: string | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    ) as unknown as typeof fetch;
    const controller = new AbortController();
    const reason = new DOMException('SIGINT', 'AbortError');
    try {
      const request = createBaseClient({ timeout: 5_000 }).request({
        url: URL_OK,
        signal: controller.signal,
      });
      controller.abort(reason);
      const error = await request.catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(Error);
      expect(error).toMatchObject({ name: 'AbortError', cause: reason });
      expect(error).not.toBeInstanceOf(RequestTimeoutError);
      expect((error as Error).message).toContain('SIGINT');
    } finally {
      globalThis.fetch = previous;
    }
  });

  it('handles a pre-aborted request as caller cancellation without waiting for timeout', async () => {
    const previous = globalThis.fetch;
    globalThis.fetch = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      if (init?.signal?.aborted) throw init.signal.reason;
      throw new Error('expected an aborted signal');
    }) as unknown as typeof fetch;
    const controller = new AbortController();
    const reason = new DOMException('already stopped', 'AbortError');
    controller.abort(reason);
    try {
      const error = await createBaseClient({ timeout: 5_000 })
        .request({ url: URL_OK, signal: controller.signal })
        .catch((caught: unknown) => caught);
      expect(error).toMatchObject({ name: 'AbortError', cause: reason });
    } finally {
      globalThis.fetch = previous;
    }
  });

  it('redacts only Nbid from errors while preserving order IDs and payment links', async () => {
    const nbid = 'nbid-sensitive-base-client';
    const orderId = 'order-visible-base-client';
    const paymentUrl = 'https://pay.test.qianwenai.com/visible-base-client';
    active = mockFetch({
      'api.test.qianwenai.com': {
        body: { message: `${nbid} ${orderId} ${paymentUrl}` },
        init: { status: 503, statusText: 'Unavailable' },
      },
    });

    const error = await createBaseClient()
      .request({
        url: URL_OK,
        body: JSON.stringify({ Nbid: nbid, ChargeOrderId: orderId, RechargeUrl: paymentUrl }),
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(nbid);
    expect((error as Error).message).toContain(orderId);
    expect((error as Error).message).toContain(paymentUrl);
  });
});

// ────────────────────────────────────────────────────────────────────
// Redirect handling — credentials must not follow redirects
// ────────────────────────────────────────────────────────────────────

describe('BaseClient.request — redirect option', () => {
  it('passes redirect: "error" to fetch to prevent credential leakage on redirects', async () => {
    const previous = globalThis.fetch;
    const recordingFetch = vi.fn(
      async (_url: string | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ code: '200' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    globalThis.fetch = recordingFetch as unknown as typeof fetch;

    try {
      const client = createBaseClient();
      await client.request({
        url: URL_OK,
        authMode: 'required',
      });
      expect(recordingFetch).toHaveBeenCalledTimes(1);
      const init = recordingFetch.mock.calls[0]?.[1];
      expect(init?.redirect).toBe('error');
    } finally {
      globalThis.fetch = previous;
    }
  });
});

interface PendingRequest {
  signal: AbortSignal;
  resolve: () => void;
  reject: (error: Error) => void;
}

function createPendingFetch(): { fetch: typeof fetch; requests: PendingRequest[] } {
  const requests: PendingRequest[] = [];
  const pendingFetch = vi.fn(
    async (_url: string | URL, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const signal = init?.signal;
        if (!signal) {
          reject(new Error('expected an independent request signal'));
          return;
        }
        const onAbort = (): void => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
        requests.push({
          signal,
          resolve: () => {
            signal.removeEventListener('abort', onAbort);
            resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
          },
          reject: (error) => {
            signal.removeEventListener('abort', onAbort);
            reject(error);
          },
        });
      }),
  ) as unknown as typeof fetch;
  return { fetch: pendingFetch, requests };
}

describe('BaseClient.request — scoped caller cancellation', () => {
  it('shares one caller listener while keeping concurrent HTTP signals and completion independent', async () => {
    const previous = globalThis.fetch;
    const pending = createPendingFetch();
    globalThis.fetch = pending.fetch;
    const controller = new AbortController();
    const dispose = createAbortListenerScope(controller.signal);
    const client = createBaseClient({ timeout: 5_000 });
    const requests = Array.from({ length: 16 }, () =>
      client.request({ url: URL_OK, signal: controller.signal }).catch((caught: unknown) => caught),
    );
    try {
      await vi.waitFor(() => expect(pending.requests).toHaveLength(16));
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1);
      expect(new Set(pending.requests.map((request) => request.signal)).size).toBe(16);
      for (const request of pending.requests) {
        expect(request.signal).not.toBe(controller.signal);
      }

      pending.requests[0]?.resolve();
      pending.requests[1]?.reject(new Error('backend unavailable'));
      expect(await requests[0]).toEqual({ ok: true });
      expect(await requests[1]).toMatchObject({
        message: expect.stringContaining('Network request failed: backend unavailable'),
      });
      for (const request of pending.requests) expect(request.signal.aborted).toBe(false);
      expect(controller.signal.aborted).toBe(false);
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1);

      const reason = new DOMException('SIGINT', 'AbortError');
      controller.abort(reason);
      const outcomes = await Promise.all(requests);
      for (const outcome of outcomes.slice(2)) {
        expect(outcome).toMatchObject({ name: 'AbortError', cause: reason });
        expect(outcome).not.toBeInstanceOf(RequestTimeoutError);
      }
      for (const request of pending.requests.slice(2)) {
        expect(request.signal.aborted).toBe(true);
        expect(request.signal.reason).toBe(reason);
      }
      expect(pending.requests[0]?.signal.aborted).toBe(false);
      expect(pending.requests[1]?.signal.aborted).toBe(false);
      dispose();
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    } finally {
      controller.abort();
      dispose();
      await Promise.all(requests);
      globalThis.fetch = previous;
    }
  });

  it('keeps per-request deadlines independent and preserves the remaining caller cancellation reason', async () => {
    vi.useFakeTimers();
    const previous = globalThis.fetch;
    const pending = createPendingFetch();
    globalThis.fetch = pending.fetch;
    const controller = new AbortController();
    const dispose = createAbortListenerScope(controller.signal);
    const outcomes = new Map<number, unknown>();
    const requests = [50, 150, 5_000].map((timeout, index) =>
      createBaseClient({ timeout })
        .request({ url: URL_OK, signal: controller.signal })
        .catch((caught: unknown) => caught)
        .then((outcome) => {
          outcomes.set(index, outcome);
          return outcome;
        }),
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(pending.requests).toHaveLength(3);
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1);
      expect(new Set(pending.requests.map((request) => request.signal)).size).toBe(3);

      await vi.advanceTimersByTimeAsync(50);
      expect(outcomes.get(0)).toBeInstanceOf(RequestTimeoutError);
      expect(outcomes.get(0)).toMatchObject({ timeoutMs: 50 });
      expect(outcomes.has(1)).toBe(false);
      expect(outcomes.has(2)).toBe(false);
      expect(pending.requests[0]?.signal.aborted).toBe(true);
      expect(pending.requests[1]?.signal.aborted).toBe(false);
      expect(pending.requests[2]?.signal.aborted).toBe(false);
      expect(controller.signal.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(100);
      expect(outcomes.get(1)).toBeInstanceOf(RequestTimeoutError);
      expect(outcomes.get(1)).toMatchObject({ timeoutMs: 150 });
      expect(outcomes.has(2)).toBe(false);
      expect(pending.requests[2]?.signal.aborted).toBe(false);

      const reason = new DOMException('SIGINT', 'AbortError');
      controller.abort(reason);
      const cancellation = await requests[2];
      expect(cancellation).toMatchObject({ name: 'AbortError', cause: reason });
      expect(cancellation).not.toBeInstanceOf(RequestTimeoutError);
      expect(pending.requests[2]?.signal.reason).toBe(reason);
      dispose();
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      controller.abort();
      dispose();
      await Promise.all(requests);
      globalThis.fetch = previous;
      vi.useRealTimers();
    }
  });
});
