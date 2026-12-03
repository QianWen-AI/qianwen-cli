import { describe, expect, it } from 'vitest';
import type { BillingFilterOptions } from '../../../src/types/billing-payg.js';
import { billingFilterValueError } from '../../../src/services/billing-filter-options.js';
import { validateBillingPaygOptions } from '../../../src/services/billing-payg-service.js';
import { buildBillingFilterValuesViewModel } from '../../../src/view-models/billing/filter-options.js';

const confirmedServices = [
  {
    code: 'sfm_inferenceFunAudio_public_cn',
    sourceName: 'FunAudio Models',
    displayName: '百聆语音模型',
    fallbackDisplayName: '百聆语音模型',
  },
  {
    code: 'agent_managedagent_public_cn',
    sourceName: 'Managed Agent Service',
    displayName: 'Managed Agent Service',
    fallbackDisplayName: 'agent_managedagent_public_cn',
  },
  {
    code: 'sfm_inferenceHH_public_cn',
    sourceName: 'Happy Models',
    displayName: 'Happy系列',
    fallbackDisplayName: 'Happy系列',
  },
  {
    code: 'sfm_ragserviceinstance_public_cn',
    sourceName: 'Knowledge Base (RAG)',
    displayName: '知识库（RAG）',
    fallbackDisplayName: '知识库（RAG）',
  },
  {
    code: 'sfm_inferenceDomain_public_cn',
    sourceName: 'Domain Models',
    displayName: '垂类模型',
    fallbackDisplayName: '垂类模型',
  },
  {
    code: 'sfm_tokenplanextrausage_public_cn',
    sourceName: 'Token Plan 按量付费',
    displayName: 'Token Plan 按量付费',
    fallbackDisplayName: 'sfm_tokenplanextrausage_public_cn',
  },
] as const;

describe('Service filter directory names', () => {
  it.each(confirmedServices)(
    'uses only an explicit console override for the $code fallback',
    ({ code, fallbackDisplayName }) => {
      const data: BillingFilterOptions = { items: [{ code, name: code }] };
      expect(buildBillingFilterValuesViewModel(data, 'service').rows).toEqual([
        [code, fallbackDisplayName],
      ]);
      expect(data).toEqual({ items: [{ code, name: code }] });
    },
  );

  it.each(confirmedServices)(
    'replaces the readable name for $code only with an explicit console override',
    ({ code, sourceName, displayName }) => {
      const data: BillingFilterOptions = { items: [{ code, name: sourceName }] };
      expect(buildBillingFilterValuesViewModel(data, 'service').rows).toEqual([
        [code, displayName],
      ]);
      expect(data).toEqual({ items: [{ code, name: sourceName }] });
    },
  );

  it('preserves exact codes, source order, and unknown entries without sorting or inventing names', () => {
    const data: BillingFilterOptions = {
      items: [
        { code: 'sfm_inferenceHH_public_cn', name: 'Happy Models' },
        { code: 'sfm_unknownservice_public_cn', name: 'Original unknown service name' },
        { code: 'agent_managedagent_public_cn', name: 'Managed Agent Service' },
        { code: 'sfm_inferenceFunAudio_public_cn', name: 'FunAudio Models' },
        { code: 'sfm_ragserviceinstance_public_cn', name: 'Knowledge Base (RAG)' },
        { code: 'sfm_inferenceDomain_public_cn', name: 'Domain Models' },
      ],
    };
    const before = structuredClone(data);
    expect(buildBillingFilterValuesViewModel(data, 'service').rows).toEqual([
      ['sfm_inferenceHH_public_cn', 'Happy系列'],
      ['sfm_unknownservice_public_cn', 'Original unknown service name'],
      ['agent_managedagent_public_cn', 'Managed Agent Service'],
      ['sfm_inferenceFunAudio_public_cn', '百聆语音模型'],
      ['sfm_ragserviceinstance_public_cn', '知识库（RAG）'],
      ['sfm_inferenceDomain_public_cn', '垂类模型'],
    ]);
    expect(data).toEqual(before);
  });

  it.each(['sfm_unknownservice_public_cn', 'Original unknown service name'])(
    'preserves unknown product name %s unchanged',
    (name) => {
      const code = 'sfm_unknownservice_public_cn';
      expect(
        buildBillingFilterValuesViewModel({ items: [{ code, name }] }, 'service').rows,
      ).toEqual([[code, name]]);
    },
  );

  it.each(['sfm_tokenplanextrausage_public_cn', 'Token Plan 按量付费'])(
    'resolves PAYG service filter %s to the exact product code',
    (service) => {
      const options = validateBillingPaygOptions(
        { granularity: 'day', service },
        new Date('2026-11-20T00:00:00Z'),
      );
      expect(options.service).toBe('sfm_tokenplanextrausage_public_cn');
    },
  );

  it.each(['model', 'api-key', 'fee-type', 'production-step'] as const)(
    '%s does not apply service labels even when its code matches a known service',
    (dimension) => {
      const data: BillingFilterOptions = {
        items: [
          {
            code: 'sfm_inferenceHH_public_cn',
            name: 'Original dimension name',
            ...(dimension === 'api-key' ? { description: 'Key description' } : {}),
          },
          { code: 'sfm_inferenceFunAudio_public_cn', name: 'sfm_inferenceFunAudio_public_cn' },
        ],
      };
      expect(buildBillingFilterValuesViewModel(data, dimension).rows).toEqual([
        [
          'sfm_inferenceHH_public_cn',
          dimension === 'api-key' ? 'Key description' : 'Original dimension name',
        ],
        [
          'sfm_inferenceFunAudio_public_cn',
          dimension === 'api-key' ? '—' : 'sfm_inferenceFunAudio_public_cn',
        ],
      ]);
    },
  );

  it('does not use the international product name dictionary', () => {
    const code = 'sfm_inferenceHH_public_intl';
    expect(
      buildBillingFilterValuesViewModel({ items: [{ code, name: code }] }, 'service').rows,
    ).toEqual([[code, code]]);
  });

  it.each(['service', 'model', 'api-key', 'fee-type', 'production-step'] as const)(
    '%s preserves a successful empty result without adding static products',
    (dimension) => {
      const data: BillingFilterOptions = { items: [] };
      const vm = buildBillingFilterValuesViewModel(data, dimension);
      expect(vm.rows).toEqual([]);
      expect(vm.emptyMessage).toBeTypeOf('string');
      expect(vm.emptyMessage.length).toBeGreaterThan(0);
      expect(data).toEqual({ items: [] });
    },
  );
});

describe('Service display names in filter errors', () => {
  it.each([
    { source: 'code', message: undefined },
    { source: 'name', message: undefined },
    { source: 'code', message: 'Ambiguous --service value "duplicate".' },
    { source: 'name', message: 'Ambiguous --service value "duplicate".' },
  ])(
    'uses the display name for $source in invalid or ambiguous filter errors without changing the classification: $message',
    ({ source, message }) => {
      const available: BillingFilterOptions = {
        items: [
          ...confirmedServices.map(({ code, sourceName }) => ({
            code,
            name: source === 'code' ? code : sourceName,
          })),
          { code: 'sfm_unknownservice_public_cn', name: 'Original unknown service name' },
        ],
      };
      const before = structuredClone(available);
      const error = billingFilterValueError('--service', ['duplicate'], available, message);
      expect(error).toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
      if (message) expect(error.message).toBe(message);
      expect(error.hint).toBe(
        [
          'Available values for --service:',
          '  "sfm_inferenceFunAudio_public_cn" ("百聆语音模型")',
          source === 'code'
            ? '  "agent_managedagent_public_cn" ("agent_managedagent_public_cn")'
            : '  "agent_managedagent_public_cn" ("Managed Agent Service")',
          '  "sfm_inferenceHH_public_cn" ("Happy系列")',
          '  "sfm_ragserviceinstance_public_cn" ("知识库（RAG）")',
          '  "sfm_inferenceDomain_public_cn" ("垂类模型")',
          source === 'code'
            ? '  "sfm_tokenplanextrausage_public_cn" ("sfm_tokenplanextrausage_public_cn")'
            : '  "sfm_tokenplanextrausage_public_cn" ("Token Plan 按量付费")',
          '  "sfm_unknownservice_public_cn" ("Original unknown service name")',
        ].join('\n'),
      );
      expect(available).toEqual(before);
    },
  );

  it.each(['--model', '--api-key-id', '--fee-type', '--production-step', '--other'])(
    'does not apply the service dictionary to %s errors',
    (flag) => {
      const error = billingFilterValueError(flag, ['invalid'], {
        items: [{ code: 'sfm_inferenceHH_public_cn', name: 'Original dimension name' }],
      });
      expect(error).toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
      expect(error.hint).toContain('sfm_inferenceHH_public_cn');
      expect(error.hint).toContain('Original dimension name');
      expect(error.hint).not.toContain('Happy系列');
    },
  );

  it('explicitly reports no available values for an empty service directory', () => {
    const error = billingFilterValueError('--service', ['invalid'], { items: [] });
    expect(error).toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
    expect(error.hint).toMatch(/no.*available|没有.*可用|暂无.*可用/i);
    expect(error.hint).not.toContain('Happy系列');
  });

  it('displays frozen options and builds hints without changing JSON data', () => {
    const available: BillingFilterOptions = {
      items: [
        { code: 'sfm_inferenceFunAudio_public_cn', name: 'FunAudio Models' },
        { code: 'sfm_tokenplanextrausage_public_cn', name: 'sfm_tokenplanextrausage_public_cn' },
      ],
    };
    const originalJson = JSON.stringify(available);
    for (const item of available.items) Object.freeze(item);
    Object.freeze(available.items);
    Object.freeze(available);
    expect(buildBillingFilterValuesViewModel(available, 'service').rows).toEqual([
      ['sfm_inferenceFunAudio_public_cn', '百聆语音模型'],
      ['sfm_tokenplanextrausage_public_cn', 'sfm_tokenplanextrausage_public_cn'],
    ]);
    expect(billingFilterValueError('--service', ['invalid'], available).hint).toBe(
      [
        'Available values for --service:',
        '  "sfm_inferenceFunAudio_public_cn" ("百聆语音模型")',
        '  "sfm_tokenplanextrausage_public_cn" ("sfm_tokenplanextrausage_public_cn")',
      ].join('\n'),
    );
    expect(JSON.stringify(available)).toBe(originalJson);
  });
});
