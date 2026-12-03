import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BillingQueryContext, type BillingQueryBudget } from '../../src/services/billing-query.js';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-03T00:00:00Z'));
});
afterEach(() => vi.useRealTimers());

function budget(): BillingQueryBudget {
  return { requests: 0, records: 0, names: 0 };
}

describe('Explicit collection budget across public query contexts', () => {
  it('continues the 200-request budget after closing the preceding page context', async () => {
    const shared = budget();
    const request = vi.fn(async () => 'complete');
    const first = new BillingQueryContext(undefined, shared);
    try {
      for (let index = 0; index < 199; index++) await first.run(request);
      expect(shared.requests).toBe(199);
    } finally {
      first.close();
    }
    const second = new BillingQueryContext(undefined, shared);
    try {
      await expect(second.run(request)).resolves.toBe('complete');
      expect(shared.requests).toBe(200);
      await expect(second.run(request)).rejects.toMatchObject({
        code: 'PROTOCOL_ERROR',
        exitCode: 1,
      });
      expect(request).toHaveBeenCalledTimes(200);
    } finally {
      second.close();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it('counts 20000 raw records across contexts and rejects 20001', () => {
    const shared = budget();
    const first = new BillingQueryContext(undefined, shared);
    first.consumeRecords(19_999);
    first.close();
    const second = new BillingQueryContext(undefined, shared);
    try {
      second.consumeRecords(1);
      expect(shared.records).toBe(20_000);
      expect(() => second.consumeRecords(1)).toThrow();
      expect(second.signal.aborted).toBe(true);
    } finally {
      second.close();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not reset fifty optional name reservations on a new page', () => {
    const shared = budget();
    const first = new BillingQueryContext(undefined, shared);
    for (let index = 0; index < 49; index++) expect(first.reserveNameRequest()).toBe(true);
    first.close();
    const second = new BillingQueryContext(undefined, shared);
    try {
      expect(second.reserveNameRequest()).toBe(true);
      expect(shared.names).toBe(50);
      expect(second.reserveNameRequest()).toBe(false);
      expect(second.signal.aborted).toBe(false);
    } finally {
      second.close();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts a fresh deadline for a later page with the same request budget', async () => {
    const shared = budget();
    const first = new BillingQueryContext(undefined, shared);
    try {
      await first.run(async () => 'first page');
    } finally {
      first.close();
    }
    await vi.advanceTimersByTimeAsync(31_000);
    const second = new BillingQueryContext(undefined, shared);
    try {
      const pending = second.run(() => new Promise<string>(() => {}));
      const assertion = expect(pending).rejects.toMatchObject({ exitCode: 3 });
      await vi.advanceTimersByTimeAsync(29_999);
      expect(second.signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await assertion;
      expect(shared.requests).toBe(2);
    } finally {
      second.close();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps independently constructed contexts isolated', async () => {
    const first = new BillingQueryContext();
    for (let index = 0; index < 50; index++) expect(first.reserveNameRequest()).toBe(true);
    first.consumeRecords(20_000);
    first.close();
    const second = new BillingQueryContext();
    try {
      expect(second.reserveNameRequest()).toBe(true);
      expect(() => second.consumeRecords(1)).not.toThrow();
      await expect(second.run(async () => 'independent')).resolves.toBe('independent');
    } finally {
      second.close();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves Ctrl+C after an optional deadline has already elapsed', async () => {
    const controller = new AbortController();
    const shared = budget();
    const first = new BillingQueryContext(controller.signal, shared);
    const pending = first.runOptional(() => new Promise<string>(() => {}));
    const assertion = expect(pending).rejects.toMatchObject({ exitCode: 3 });
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
    first.close();
    controller.abort();
    const second = new BillingQueryContext(controller.signal, shared);
    const request = vi.fn(async () => 'must not dispatch');
    try {
      await expect(second.run(request)).rejects.toMatchObject({ exitCode: 130 });
      expect(request).not.toHaveBeenCalled();
    } finally {
      second.close();
    }
    expect(vi.getTimerCount()).toBe(0);
  });
});
