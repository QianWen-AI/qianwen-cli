import { getEventListeners, getMaxListeners } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAbortListenerScope, subscribeAbort } from '../../src/utils/abort-listeners.js';

const cleanups: Array<() => void> = [];

function scope(signal: AbortSignal): () => void {
  const cleanup = createAbortListenerScope(signal);
  cleanups.push(cleanup);
  return cleanup;
}

function subscribe(signal: AbortSignal, callback: () => void): () => void {
  const cleanup = subscribeAbort(signal, callback);
  cleanups.push(cleanup);
  return cleanup;
}

afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups.length = 0;
});

describe('abort listener scopes', () => {
  it('shares one native listener across more than ten subscriptions without raising the limit', () => {
    const controller = new AbortController();
    const listenerLimit = getMaxListeners(controller.signal);
    const dispose = scope(controller.signal);
    const callbacks = Array.from({ length: 24 }, () => vi.fn());
    for (const callback of callbacks) subscribe(controller.signal, callback);

    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1);
    expect(getMaxListeners(controller.signal)).toBe(listenerLimit);

    controller.abort(new DOMException('SIGINT', 'AbortError'));
    for (const callback of callbacks) expect(callback).toHaveBeenCalledOnce();
    dispose();
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    expect(getMaxListeners(controller.signal)).toBe(listenerLimit);
  });

  it.each([true, false])(
    'calls both subscriptions when the same callback is registered twice (scoped=%s)',
    (scoped) => {
      const controller = new AbortController();
      if (scoped) scope(controller.signal);
      const callback = vi.fn();
      subscribe(controller.signal, callback);
      subscribe(controller.signal, callback);

      controller.abort();

      expect(callback).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    [true, 0],
    [true, 1],
    [false, 0],
    [false, 1],
  ] as const)(
    'removes only one subscription when callbacks are identical (scoped=%s, removed=%s)',
    (scoped, index) => {
      const controller = new AbortController();
      if (scoped) scope(controller.signal);
      const callback = vi.fn();
      const subscriptions = [
        subscribe(controller.signal, callback),
        subscribe(controller.signal, callback),
      ];

      subscriptions[index]?.();
      subscriptions[index]?.();
      controller.abort();

      expect(callback).toHaveBeenCalledOnce();
    },
  );

  it('keeps active subscriptions after out-of-order and repeated cleanup', () => {
    const controller = new AbortController();
    const dispose = scope(controller.signal);
    const callbacks = Array.from({ length: 4 }, () => vi.fn());
    const subscriptions = callbacks.map((callback) => subscribe(controller.signal, callback));

    subscriptions[2]?.();
    subscriptions[1]?.();
    subscriptions[2]?.();
    controller.abort();
    subscriptions[0]?.();
    subscriptions[0]?.();
    dispose();
    dispose();

    expect(callbacks[0]).toHaveBeenCalledOnce();
    expect(callbacks[1]).not.toHaveBeenCalled();
    expect(callbacks[2]).not.toHaveBeenCalled();
    expect(callbacks[3]).toHaveBeenCalledOnce();
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  it.each([true, false])(
    'immediately invokes pre-aborted subscriptions without native listeners (scoped=%s)',
    (scoped) => {
      const controller = new AbortController();
      controller.abort(new DOMException('already stopped', 'AbortError'));
      if (scoped) scope(controller.signal);
      const callback = vi.fn();

      const unsubscribe = subscribe(controller.signal, callback);
      expect(callback).toHaveBeenCalledOnce();
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
      unsubscribe();
      unsubscribe();
      expect(callback).toHaveBeenCalledOnce();
    },
  );

  it('isolates cancellation and cleanup between different signals', () => {
    const first = new AbortController();
    const second = new AbortController();
    const disposeFirst = scope(first.signal);
    const disposeSecond = scope(second.signal);
    const firstCallback = vi.fn();
    const secondCallback = vi.fn();
    subscribe(first.signal, firstCallback);
    subscribe(second.signal, secondCallback);

    first.abort();
    disposeFirst();
    expect(firstCallback).toHaveBeenCalledOnce();
    expect(secondCallback).not.toHaveBeenCalled();
    expect(getEventListeners(second.signal, 'abort')).toHaveLength(1);

    second.abort();
    disposeSecond();
    expect(secondCallback).toHaveBeenCalledOnce();
    expect(getEventListeners(first.signal, 'abort')).toHaveLength(0);
    expect(getEventListeners(second.signal, 'abort')).toHaveLength(0);
  });

  it('uses separate native listeners for signals without an explicit scope', () => {
    const controller = new AbortController();
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribeFirst = subscribe(controller.signal, first);
    const unsubscribeSecond = subscribe(controller.signal, second);

    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(2);
    unsubscribeFirst();
    unsubscribeFirst();
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1);
    controller.abort();
    unsubscribeSecond();

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  it('preserves active subscriptions when a scope is disposed early', () => {
    const controller = new AbortController();
    const dispose = scope(controller.signal);
    const callback = vi.fn();
    const unsubscribeFirst = subscribe(controller.signal, callback);
    const unsubscribeSecond = subscribe(controller.signal, callback);

    dispose();
    dispose();
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1);
    const newCallback = vi.fn();
    const unsubscribeNew = subscribe(controller.signal, newCallback);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(2);
    unsubscribeFirst();
    unsubscribeFirst();
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(2);
    controller.abort();
    unsubscribeSecond();
    unsubscribeNew();

    expect(callback).toHaveBeenCalledOnce();
    expect(newCallback).toHaveBeenCalledOnce();
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  it('removes a disposed scope listener after its last active subscription is cleaned up', () => {
    const controller = new AbortController();
    const dispose = scope(controller.signal);
    const unsubscribeFirst = subscribe(controller.signal, vi.fn());
    const unsubscribeSecond = subscribe(controller.signal, vi.fn());

    dispose();
    unsubscribeFirst();
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1);
    unsubscribeSecond();
    unsubscribeSecond();
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  it('leaves no listeners after normal cleanup and restores unscoped subscriptions', () => {
    const controller = new AbortController();
    const dispose = scope(controller.signal);
    const unsubscribe = subscribe(controller.signal, vi.fn());
    unsubscribe();
    dispose();
    dispose();
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);

    const first = subscribe(controller.signal, vi.fn());
    const second = subscribe(controller.signal, vi.fn());
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(2);
    first();
    second();
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });
});
