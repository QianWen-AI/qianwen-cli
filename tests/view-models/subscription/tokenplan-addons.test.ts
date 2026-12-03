import { describe, expect, it } from 'vitest';
import { buildTokenPlanAddonsViewModel } from '../../../src/view-models/subscription/tokenplan-addons.js';
import { tokenPlanAddonsLines } from '../../../src/output/text/tokenplan-addons.js';
import type { TokenPlanAddonsResult } from '../../../src/types/tokenplan-addons.js';

const result: TokenPlanAddonsResult = {
  parent: null,
  items: [
    {
      addonId: 'full-addon-id-01234567890123456789012345678901234567890123456789',
      status: 'active',
      startAt: '2026-10-30T00:00:00.000Z',
      endAt: null,
      totalCredits: '100.000000000001',
      remainingCredits: '0',
      remainingPct: 0,
    },
  ],
  pagination: { page: 1, pageSize: 10, totalCount: 1, hasMore: false },
  completeness: 'complete',
  diagnostics: [],
  exitCode: 0,
};
describe('TokenPlanAddonsViewModel', () => {
  it('hides unavailable parent ID and Tier without changing JSON or failure notes', () => {
    const parent = {
      subscriptionId: null,
      commodityCode: 'sfm_tokenplanteams_dp_cn',
      edition: 'team' as const,
      tier: null,
      status: 'active' as const,
      endAt: null,
    };
    for (const value of [null, parent]) {
      const vm = buildTokenPlanAddonsViewModel({ ...result, parent: value }, 'team');
      expect(vm.parentLines.join('\n')).not.toContain('Parent Subscription ID:');
      expect(vm.parentLines.join('\n')).not.toContain('Tier:');
      expect(vm.data.parent).toEqual(value);
    }
    const vm = buildTokenPlanAddonsViewModel(
      { ...result, parent: { ...parent, subscriptionId: 'parent-1', tier: 'Standard' } },
      'team',
    );
    expect(vm.parentLines).toContain('Parent Subscription ID: parent-1');
    expect(vm.parentLines).toContain('Tier: Standard');
  });
  it.each([
    { edition: 'individual' as const, prefix: 'sfm_tokenplansoloaddon_public_cn-' },
    { edition: 'team' as const, prefix: 'sfm_tokenplanteamsaddon_dp_cn-' },
  ])(
    'shortens only table IDs for $edition and preserves exact IDs elsewhere',
    ({ edition, prefix }) => {
      const items = ['suffix-a', 'suffix-b'].map((suffix) => ({
        ...result.items![0]!,
        addonId: prefix + suffix,
      }));
      const vm = buildTokenPlanAddonsViewModel({ ...result, items }, edition);
      expect(vm.tableRows.map((row) => row[0])).toEqual(['suffix-a', 'suffix-b']);
      expect(vm.tableIdPrefix).toBe(prefix);
      expect(vm.rows.map((row) => row[0])).toEqual(items.map((item) => item.addonId));
      expect(vm.data.items).toEqual(items);
      expect(vm.data).not.toHaveProperty('tableIdPrefix');
      const text = tokenPlanAddonsLines(vm, 240).join('\n');
      expect(text).toContain('suffix-a');
      const narrow = tokenPlanAddonsLines(vm, 60).join('\n');
      expect(narrow.replace(/\s/g, '')).toContain(prefix + 'suffix-a');
      expect(text).toContain(`Add-on ID prefix: ${prefix}`);
    },
  );
  it.each(
    [
      ['sfm_tokenplansoloaddon_public_cn-suffix', 'unrelated-suffix'],
      ['sfm_tokenplansoloaddon_public_cn-'],
      ['sfm_tokenplansoloaddon_public_cnX-suffix'],
      ['sfm_tokenplanteamsaddon_dp_cn-suffix'],
      ['shared-arbitrary-prefix-a', 'shared-arbitrary-prefix-b'],
      [],
    ].map((ids) => ({ ids })),
  )('does not infer or remove unmatched prefixes: $ids', ({ ids }) => {
    const items = ids.map((addonId) => ({ ...result.items![0]!, addonId }));
    const vm = buildTokenPlanAddonsViewModel({ ...result, items }, 'individual');
    expect(vm.tableRows).toEqual(vm.rows);
    expect(vm.tableIdPrefix).toBeNull();
  });
  it('JSON: preserves precision, nulls and identity, without internal fields or synthetic asOf', () => {
    const vm = buildTokenPlanAddonsViewModel(result, 'team');
    expect(vm.data).not.toHaveProperty('exitCode');
    expect(vm.data).not.toHaveProperty('asOf');
    expect(vm.data.items).toEqual(result.items);
    expect(vm.data.parent).toBeNull();
  });
  it.each([60, 120, 240])('layout: complete fields and ID at %s columns', (width) => {
    const vm = buildTokenPlanAddonsViewModel(result, 'team');
    const text = tokenPlanAddonsLines(vm, width).join('\n');
    const table = text
      .split('\n')
      .filter((line) => line.includes('│'))
      .slice(1);
    if (table.length)
      expect(table.map((line) => line.split('│')[0].trim()).join('')).toBe(
        result.items![0]!.addonId,
      );
    else expect(text.replace(/\s/g, '')).toContain(result.items![0]!.addonId);
    for (const label of [
      'Add-on ID',
      'Status',
      'Start At',
      'End At',
      'Total Credits',
      'Remaining Credits',
      'Remaining (%)',
    ])
      expect(text).toContain(label);
    expect(text).toContain('Asia/Shanghai');
    expect(text).toContain('CREDITS interval');
    expect(text).toContain('2026-10-30 08:00:00');
    expect(text).not.toContain('\x1b');
  });
  it('team: CREDITS interval note appears only with displayed add-on rows', () => {
    expect(
      tokenPlanAddonsLines(buildTokenPlanAddonsViewModel(result, 'team'), 120).join('\n'),
    ).toContain('CREDITS interval');
    for (const pagination of [
      { ...result.pagination, totalCount: 0 },
      { ...result.pagination, totalCount: null, hasMore: null },
    ]) {
      const vm = buildTokenPlanAddonsViewModel({ ...result, items: null, pagination }, 'team');
      const text = tokenPlanAddonsLines(vm, 120).join('\n');
      expect(text).not.toContain('CREDITS interval');
      expect(text).toContain('Times: Asia/Shanghai (UTC+8).');
      expect(text.match(/Times: Asia\/Shanghai/g)).toHaveLength(1);
    }
  });
  it('hides the pagination footer for an explicit empty result', () => {
    expect(buildTokenPlanAddonsViewModel(result, 'team').footer).toBe(
      'Page 1/1 | Page size 10 | Showing 1 of 1 | Has more: no',
    );
    const empty = buildTokenPlanAddonsViewModel(
      { ...result, items: null, pagination: { ...result.pagination, totalCount: 0 } },
      'team',
    );
    expect(empty.footer).toBeNull();
    expect(tokenPlanAddonsLines(empty, 120).join('\n')).not.toContain('Page 1/1');
    const failed = buildTokenPlanAddonsViewModel(
      {
        ...result,
        items: null,
        pagination: { ...result.pagination, totalCount: null, hasMore: null },
      },
      'team',
    );
    expect(failed.footer).toContain('unknown');
  });
  it('failed scan: unavailable rather than successful empty state', () => {
    const vm = buildTokenPlanAddonsViewModel(
      {
        ...result,
        items: null,
        pagination: { ...result.pagination, totalCount: null, hasMore: null },
        completeness: 'partial',
        exitCode: 3,
      },
      'individual',
    );
    const text = tokenPlanAddonsLines(vm, 120).join('\n');
    expect(text).toContain('Add-on records unavailable');
    expect(text).not.toContain('No matching add-ons.');
  });
  it('explicit empty result: stable empty state', () => {
    const vm = buildTokenPlanAddonsViewModel(
      { ...result, items: null, pagination: { ...result.pagination, totalCount: 0 } },
      'individual',
    );
    expect(tokenPlanAddonsLines(vm, 120).join('\n')).toContain('No matching add-ons.');
  });
});
