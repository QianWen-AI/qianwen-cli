import { describe, expect, it } from 'vitest';
import { parseSoloAddons } from '../../../src/api/parsers/solo-addons.js';

const item = {
  orderId: 'addon-1',
  status: 'ACTIVE',
  startTime: 1793005236000,
  endTime: 1795708800000,
  totalCredits: '20000.000000000001',
  remainingCredits: '0',
};
const response = (items: unknown[] = [item]) => ({
  code: 'SUCCESS',
  success: true,
  data: { total: items.length, pageNum: 1, pageSize: 10, items },
});

describe('parseSoloAddons', () => {
  it('precision, zero and explicit ACTIVE status', () => {
    const result = parseSoloAddons(response());
    expect(result.items[0]).toMatchObject({
      addonId: 'addon-1',
      status: 'active',
      totalCredits: '20000.000000000001',
      remainingCredits: '0',
      remainingPct: 0,
      startAt: new Date(item.startTime).toISOString(),
    });
    expect(result.diagnostics).toEqual([]);
  });
  it.each([null, '', -1, Number.MAX_SAFE_INTEGER + 1, '1.0000000000001'])(
    'invalid remaining Credits: %s',
    (value) => {
      const result = parseSoloAddons(response([{ ...item, remainingCredits: value }]));
      expect(result.items[0].remainingCredits).toBeNull();
      expect(result.items[0].remainingPct).toBeNull();
      expect(result.diagnostics.length).toBeGreaterThan(0);
    },
  );
  it('excess remaining Credits and unknown status', () => {
    const result = parseSoloAddons(
      response([{ ...item, totalCredits: 1, remainingCredits: 2, status: 'NEW' }]),
    );
    expect(result.items[0]).toMatchObject({ status: 'unknown', remainingCredits: null });
  });
  it('explicit empty page and invalid envelopes', () => {
    expect(parseSoloAddons(response([])).items).toEqual([]);
    for (const raw of [
      null,
      { ...response(), success: false },
      { data: {} },
      response([{}]),
      { ...response(), data: { ...response().data, pageNum: 0 } },
    ]) {
      expect(() => parseSoloAddons(raw)).toThrow();
    }
  });
});
