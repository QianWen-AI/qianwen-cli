import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { getLongDescription } from '../../../src/utils/commander-helpers.js';
import type { BillingPaygBreakdown, BillingPaygOptions } from '../../../src/types/billing-payg.js';
import { runCommand } from '../../helpers/run-command.js';
import { getPaygBreakdown } from '../../../src/services/billing-payg-service.js';
import {
  billingRowsFixture,
  makeBillingMockApiClient as makeMockApiClient,
} from '../../helpers/billing-page-fixture.js';
import type { renderBillingPaygBreakdown } from '../../../src/ui/BillingPaygBreakdown.js';
import type { BillingPaygCollectionCache } from '../../../src/services/billing-payg-service.js';
import { CliError } from '../../../src/utils/errors.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  filterValues: vi.fn(),
  auth: vi.fn(),
  table: vi.fn(),
  feeTypesTable: vi.fn(),
}));
vi.mock('../../../src/services/index.js', () => ({
  createServices: () => ({
    billingService: {
      getPaygBillBreakdown: mocks.query,
      getPaygFilterValues: mocks.filterValues,
    },
  }),
}));
vi.mock('../../../src/auth/credentials.js', () => ({ ensureAuthenticated: mocks.auth }));
vi.mock('../../../src/config/manager.js', () => ({
  getEffectiveConfig: () => ({ 'output.format': 'auto' }),
}));
vi.mock('../../../src/ui/spinner.js', () => ({
  withSpinner: async (_label: string, load: () => Promise<unknown>) => load(),
  clearSpinnerLine: () => {},
}));
vi.mock('../../../src/ui/BillingPaygBreakdown.js', () => ({
  renderBillingPaygBreakdown: mocks.table,
}));
vi.mock('../../../src/ui/BillingFeeTypes.js', () => ({
  renderBillingFeeTypes: mocks.feeTypesTable,
}));
import { registerBillingPaygBreakdownCommand } from '../../../src/commands/billing/payg-breakdown.js';

const data: BillingPaygBreakdown = {
  period: { from: '2026-11', to: '2026-11' },
  items: [
    {
      billingMonth: '2026-11',
      serviceName: 'Service',
      model: 'custom',
      payableAmount: '0.00',
      currency: 'CNY',
    },
  ],
  pagination: { page: 1, pageSize: 20, totalCount: 1, hasMore: false },
  collectionCompleteness: 'complete',
};
const build = (program: Command) => registerBillingPaygBreakdownCommand(program.command('billing'));
const filterDiscoveryHint = (dimension: string) =>
  `Run: qianwen billing payg-breakdown --list-filter-values ${dimension} to view available codes and names.`;

beforeEach(() => {
  mocks.query.mockReset().mockResolvedValue(data);
  mocks.feeTypesTable.mockReset().mockResolvedValue(undefined);
  mocks.filterValues
    .mockReset()
    .mockResolvedValue({ items: [{ code: 'exact_backend+值', name: '后端名称' }] });
  mocks.auth.mockReset();
  mocks.table.mockReset().mockResolvedValue(undefined);
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-03T00:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('billing payg-breakdown command', () => {
  it.each(
    [
      { flag: '--service', dimension: 'COMMODITY_CODE' },
      { flag: '--model', dimension: 'BASE_MODEL' },
      { flag: '--fee-type', dimension: 'LINE_ITEM_CATEGORY' },
      { flag: '--production-step', dimension: 'MAAS_TYPE' },
    ].flatMap((item) => ['json', 'text', 'table'].map((format) => ({ ...item, format }))),
  )(
    'shows available values in $format for an invalid $flag after authenticating and before requesting bills',
    async ({ flag, dimension, format }) => {
      const api = makeMockApiClient({
        flat: async ({ action, params }) => {
          if (action === 'LoadHumanInfo')
            return { Success: true, Data: { SellerInfoDto: { Nbid: 'nbid-fixture' } } };
          expect(params?.DimField).toBe(dimension);
          return { Data: [{ Code: 'available-code', Name: 'Available name' }] };
        },
      });
      mocks.query.mockImplementation(
        (query: BillingPaygOptions, time: Date, cache: BillingPaygCollectionCache) =>
          getPaygBreakdown(api, query, undefined, time, cache),
      );
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--granularity',
        'day',

        flag,
        'not-listed',
        '--format',
        format,
      ]);
      expect(result.exitCode).toBe(4);
      expect(result.stdout).toBe('');
      if (format === 'json')
        expect(JSON.parse(result.stderr).error).toMatchObject({
          code: 'INVALID_ARGUMENT',
          exit_code: 4,
          hint: expect.stringContaining('available-code'),
        });
      expect(result.stderr).toContain('available-code');
      expect(result.stderr).toContain('Available name');
      expect(mocks.auth).toHaveBeenCalledOnce();
      expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
        'LoadHumanInfo',
        'MaasConsumeSummaryDimensionValues',
      ]);
      expect(mocks.table).not.toHaveBeenCalled();
    },
  );

  it('reuses the validated directory and cached bill snapshot across display pages', async () => {
    const code = 'service-a';
    const api = makeMockApiClient({
      flat: async ({ action }) => {
        if (action === 'LoadHumanInfo')
          return { Success: true, Data: { SellerInfoDto: { Nbid: 'nbid-fixture' } } };
        if (action === 'MaasConsumeSummaryDimensionValues')
          return { Data: [{ Code: code, Name: 'Available service' }] };
        return billingRowsFixture(
          ['one', 'two'].map((HashKey) => ({
            HashKey,
            BillingMonth: '2026-11',
            BillingDate: '2026-11-03',
            CommodityCode: code,
            BaseModel: 'qwen-plus',
            Currency: 'CNY',
            RequireAmount: '0.10',
          })),
        );
      },
    });
    mocks.query.mockImplementation(
      (query: BillingPaygOptions, time: Date, cache: BillingPaygCollectionCache) =>
        getPaygBreakdown(api, query, undefined, time, cache),
    );
    mocks.table.mockImplementationOnce(
      async (_vm, navigation: NonNullable<Parameters<typeof renderBillingPaygBreakdown>[1]>) => {
        await vi.advanceTimersByTimeAsync(60_000);
        const second = await navigation.loadPage(2);
        expect(second.data.items[0]).toMatchObject({ billItemId: 'two' });
      },
    );
    const result = await runCommand(build, [
      'billing',
      'payg-breakdown',
      '--granularity',
      'day',

      '--service',
      code,
      '--page-size',
      '1',
      '--format',
      'table',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(api.callFlatApi.mock.calls.map(([call]) => call.action)).toEqual([
      'LoadHumanInfo',
      'MaasConsumeSummaryDimensionValues',
      'MaasListConsumeSummary',
      'MaasListConsumeSummary',
    ]);
    expect(mocks.query.mock.calls[1][2]).toBe(mocks.query.mock.calls[0][2]);
  });

  it.each(
    [
      ['service', 'COMMODITY_CODE'],
      ['model', 'BASE_MODEL'],
      ['api-key', 'API_KEY_ID'],
      ['production-step', 'MAAS_TYPE'],
      ['fee-type', 'LINE_ITEM_CATEGORY'],
    ].flatMap(([dimension, backend]) =>
      ['json', 'text', 'table'].map((format) => ({ dimension, backend, format })),
    ),
  )(
    'prints the complete $dimension directory statically in $format',
    async ({ dimension, backend, format }) => {
      const item =
        dimension === 'api-key'
          ? { code: 'exact_backend+值', name: '后端名称', description: '密钥描述' }
          : { code: 'exact_backend+值', name: '后端名称' };
      mocks.filterValues.mockResolvedValueOnce({ items: [item] });
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--list-filter-values',
        dimension,
        '--format',
        format,
      ]);
      expect(result.exitCode).toBeUndefined();
      expect(mocks.filterValues).toHaveBeenCalledWith(backend, expect.any(AbortSignal));
      expect(mocks.query).not.toHaveBeenCalled();
      expect(mocks.table).not.toHaveBeenCalled();
      if (format === 'json') expect(JSON.parse(result.stdout)).toEqual({ items: [item] });
      else if (format === 'text') {
        expect(result.stdout).toContain('exact_backend+值');
        expect(result.stdout).toContain(item.description ?? item.name);
        expect(result.stdout).not.toContain('\u001b');
      } else
        expect(mocks.feeTypesTable).toHaveBeenCalledWith(
          expect.objectContaining({ rows: [[item.code, item.description ?? item.name]] }),
        );
    },
  );
  it.each(
    [
      ['--granularity', 'day'],
      ['--from', '2026-11-01'],
      ['--to', '2026-11-02'],
      ['--service', 'service'],
      ['--model', 'model'],
      ['--api-key-id', 'key'],
      ['--workspace-id', 'ws'],
      ['--fee-type', 'fee'],
      ['--production-step', 'step'],
      ['--page', '1'],
      ['--page-size', '20'],
    ].flatMap((flags) => [false, true].map((reverse) => ({ flags, reverse }))),
  )(
    'rejects combining directory discovery with $flags in either order (reverse=$reverse) before any request',
    async ({ flags, reverse }) => {
      const discovery = ['--list-filter-values', 'service'];
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        ...(reverse ? [...flags, ...discovery] : [...discovery, ...flags]),
        '--format',
        'json',
      ]);
      expect(result.exitCode).toBe(4);
      expect(result.stdout).toBe('');
      expect(mocks.auth).not.toHaveBeenCalled();
      expect(mocks.filterValues).not.toHaveBeenCalled();
      expect(mocks.query).not.toHaveBeenCalled();
    },
  );
  it.each(['unknown', '__proto__', 'SERVICE'])(
    'rejects invalid dimension %s early',
    async (dimension) => {
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--list-filter-values',
        dimension,
        '--format',
        'json',
      ]);
      expect(result.exitCode).toBe(4);
      expect(mocks.auth).not.toHaveBeenCalled();
      expect(mocks.filterValues).not.toHaveBeenCalled();
    },
  );
  it('does not print a late empty directory after cancellation', async () => {
    mocks.filterValues.mockImplementation(async () => {
      process.emit('SIGINT');
      return { items: [] };
    });
    const result = await runCommand(build, [
      'billing',
      'payg-breakdown',
      '--list-filter-values',
      'model',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(130);
    expect(result.stdout).toBe('');
  });

  it.each(['json', 'text', 'table'])(
    'lists fee types in %s without granularity or dates',
    async (format) => {
      mocks.filterValues.mockResolvedValue({ items: [{ code: 'Usage', name: '使用量' }] });
      const listenerCount = process.listenerCount('SIGINT');
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--list-filter-values',
        'fee-type',
        '--format',
        format,
      ]);
      expect(result.exitCode).toBeUndefined();
      expect(result.stderr).toBe('');
      expect(mocks.auth).toHaveBeenCalledOnce();
      expect(mocks.filterValues).toHaveBeenCalledWith(
        'LINE_ITEM_CATEGORY',
        expect.any(AbortSignal),
      );
      expect(mocks.query).not.toHaveBeenCalled();
      expect(mocks.table).not.toHaveBeenCalled();
      expect(process.listenerCount('SIGINT')).toBe(listenerCount);
      expect(mocks.filterValues.mock.calls[0][1].aborted).toBe(true);
      if (format === 'json') {
        expect(JSON.parse(result.stdout)).toEqual({ items: [{ code: 'Usage', name: '使用量' }] });
        expect(mocks.feeTypesTable).not.toHaveBeenCalled();
      } else if (format === 'text') {
        expect(result.stdout).toContain('FEE TYPES');
        expect(result.stdout).toContain('使用量');
        expect(result.stdout).toContain('Use the Code value with --fee-type');
        expect(result.stdout).toContain('Note:');
        expect(result.stdout).not.toContain('\u001b');
      } else {
        expect(mocks.feeTypesTable).toHaveBeenCalledWith(
          expect.objectContaining({
            headers: ['Code', 'Name'],
            rows: [['Usage', '使用量']],
          }),
        );
      }
    },
  );

  it.each(['json', 'text', 'table'])(
    'does not invent fixed fee types for a successful empty list in %s',
    async (format) => {
      mocks.filterValues.mockResolvedValue({ items: [] });
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--list-filter-values',
        'fee-type',
        '--format',
        format,
      ]);
      expect(result.exitCode).toBeUndefined();
      if (format === 'json') expect(JSON.parse(result.stdout)).toEqual({ items: [] });
      else if (format === 'text')
        expect(result.stdout).toContain('No fee types were found in your account history.');
      else expect(mocks.feeTypesTable.mock.calls[0][0].rows).toEqual([]);
      expect(mocks.query).not.toHaveBeenCalled();
    },
  );

  it.each([2, 3, 1] as const)(
    'preserves fee type lookup failure exit code %i without printing success output',
    async (exitCode) => {
      const error = new CliError({ code: 'FIXTURE_FAILURE', message: 'Fixture failed.', exitCode });
      if (exitCode === 2)
        mocks.auth.mockImplementation(() => {
          throw error;
        });
      else mocks.filterValues.mockRejectedValue(error);
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--list-filter-values',
        'fee-type',
        '--format',
        'json',
      ]);
      expect(result.exitCode).toBe(exitCode);
      expect(result.stdout).toBe('');
      expect(JSON.parse(result.stderr).error.code).toBe('FIXTURE_FAILURE');
      expect(mocks.query).not.toHaveBeenCalled();
      expect(mocks.feeTypesTable).not.toHaveBeenCalled();
    },
  );

  it('cleans up listeners and suppresses late results when fee type lookup is canceled', async () => {
    const listeners = process.listenerCount('SIGINT');
    mocks.filterValues.mockImplementation(async () => {
      process.emit('SIGINT');
      return { items: [{ code: 'Usage', name: '使用量' }] };
    });
    const result = await runCommand(build, [
      'billing',
      'payg-breakdown',
      '--list-filter-values',
      'fee-type',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(130);
    expect(result.stdout).toBe('');
    expect(process.listenerCount('SIGINT')).toBe(listeners);
  });

  it('filters by fee type without querying the directory or restricting new backend codes', async () => {
    const result = await runCommand(build, [
      'billing',
      'payg-breakdown',
      '--granularity',
      'day',

      '--fee-type',
      'NewBackendCategory',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(mocks.query).toHaveBeenCalledWith(
      expect.objectContaining({ feeType: 'NewBackendCategory' }),
      expect.any(Date),
      expect.any(Object),
    );
    expect(mocks.filterValues).not.toHaveBeenCalled();
  });

  it('shares the collection and validation date across interactive pages and cleans up on exit', async () => {
    mocks.query.mockImplementation(async (options, _time, cache: BillingPaygCollectionCache) => {
      cache.rows = [{ fixture: 'command-owned' }];
      return {
        ...data,
        pagination: { ...data.pagination, page: options.page, pageSize: 1, totalCount: 2 },
      };
    });
    let signal: AbortSignal | undefined;
    mocks.table.mockImplementationOnce(
      async (_vm, navigation: NonNullable<Parameters<typeof renderBillingPaygBreakdown>[1]>) => {
        signal = navigation.signal;
        await vi.advanceTimersByTimeAsync(60_000);
        const page = await navigation.loadPage(2);
        expect(page.data.pagination.page).toBe(2);
        expect(page.filters).toBe(_vm.filters);
        expect(page.filters).toBe('Filters: service=Model Inference');
        expect(signal.aborted).toBe(false);
      },
    );
    const listeners = process.listenerCount('SIGINT');
    const output = await runCommand(build, [
      'billing',
      'payg-breakdown',
      '--granularity',
      'month',
      '--service',
      'Model Inference',
      '--page-size',
      '1',
      '--format',
      'table',
    ]);
    expect(output.exitCode).toBeUndefined();
    expect(mocks.query.mock.calls.map(([options]) => options.page)).toEqual([1, 2]);
    expect(mocks.query.mock.calls[1][1]).toEqual(mocks.query.mock.calls[0][1]);
    expect(mocks.query.mock.calls[1][2]).toBe(mocks.query.mock.calls[0][2]);
    expect(mocks.query.mock.calls[0][2]).not.toHaveProperty('rows');
    expect(signal?.aborted).toBe(true);
    expect(process.listenerCount('SIGINT')).toBe(listeners);
  });
  it('keeps an unfiltered daily page unfiltered after navigation', async () => {
    mocks.table.mockImplementationOnce(
      async (vm, navigation: NonNullable<Parameters<typeof renderBillingPaygBreakdown>[1]>) => {
        expect(vm.filters).toBe('Filters: none');
        const page = await navigation.loadPage(2);
        expect(page.filters).toBe(vm.filters);
      },
    );
    const result = await runCommand(build, [
      'billing',
      'payg-breakdown',
      '--granularity',
      'day',

      '--from',
      '2026-10-28',
      '--to',
      '2026-11-03',
      '--format',
      'table',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(mocks.query.mock.calls.map(([options]) => options.page)).toEqual([1, 2]);
  });
  it('keeps the same validation date through authentication across Shanghai midnight', async () => {
    const validationTime = new Date('2026-11-03T15:59:59.999Z');
    vi.setSystemTime(validationTime);
    mocks.auth.mockImplementation(() => vi.setSystemTime(new Date('2026-11-03T16:00:00Z')));
    const api = makeMockApiClient({
      flat: async (request) =>
        request.action === 'LoadHumanInfo'
          ? { Success: true, Data: { SellerInfoDto: { Nbid: 'nbid-fixture' } } }
          : { Data: [], TotalCount: 0, MaxResults: request.params?.MaxResults, NextToken: '' },
    });
    mocks.query.mockImplementation((options, now) =>
      getPaygBreakdown(api, options, undefined, now),
    );
    const result = await runCommand(build, [
      'billing',
      'payg-breakdown',
      '--granularity',
      'day',

      '--from',
      '2026-10-05',
      '--to',
      '2026-11-03',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(JSON.parse(result.stdout).period).toEqual({ from: '2026-10-05', to: '2026-11-03' });
    expect(mocks.query.mock.calls[0]?.[1]).toEqual(validationTime);
    expect(api.callFlatApi).toHaveBeenCalledTimes(2);
  });
  it('shows help without authenticating or querying bills', async () => {
    const result = await runCommand(build, ['billing', 'payg-breakdown', '--help']);
    expect(result.exitCode).toBeUndefined();
    const output: string[] = [];
    const program = new Command().configureOutput({ writeOut: (text) => output.push(text) });
    build(program);
    const description = getLongDescription(program.commands[0].commands[0]);
    expect(description).toContain('Show monthly PAYG bills or daily charge items.');
    program.commands[0].commands[0].outputHelp();
    const help = output.join('').replace(/\s+/g, ' ');
    expect(help).toMatch(/automat(?:ic|ically).*validat|自动.*校验/i);
    expect(help).toMatch(/available.*(?:codes|values)|可用.*(?:编码|值)/i);
    expect(help).toContain('--list-filter-values');
    expect(mocks.auth).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.filterValues).not.toHaveBeenCalled();
  });

  it.each(['json', 'text', 'table'])(
    'retains repeated filter selections in %s and supports a single value',
    async (format) => {
      mocks.query.mockResolvedValue(data);
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--granularity',
        'day',

        '--service',
        'Model Inference',
        '--service',
        'Model Training',
        '--model',
        'base-a',
        '--model',
        'base-b',
        '--api-key-id',
        'key-a',
        '--api-key-id',
        'key-b',
        '--fee-type',
        'Usage',
        '--fee-type',
        'Coupon',
        '--production-step',
        'inference',
        '--production-step',
        'training',
        '--format',
        format,
      ]);
      expect(result.exitCode).toBeUndefined();
      expect(mocks.query).toHaveBeenCalledWith(
        expect.objectContaining({
          service: ['Model Inference', 'Model Training'],
          model: ['base-a', 'base-b'],
          apiKeyId: ['key-a', 'key-b'],
          feeType: ['Usage', 'Coupon'],
          productionStep: ['inference', 'training'],
        }),
        expect.any(Date),
        expect.any(Object),
      );
      if (format === 'text')
        expect(result.stdout).toContain('productionStep=[inference, training]');
      if (format === 'table')
        expect(mocks.table.mock.calls[0]?.[0].filters).toContain(
          'productionStep=[inference, training]',
        );
    },
  );

  it.each(
    (['day', 'month'] as const).flatMap((granularity) =>
      ['json', 'text', 'table'].map((format) => ({ granularity, format })),
    ),
  )(
    '$granularity forwards both deduplicated service and model arguments in $format',
    async ({ granularity, format }) => {
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--granularity',
        granularity,
        '--service',
        'service-a',
        '--service',
        'service-b',
        '--service',
        'service-a',
        '--model',
        'base-a',
        '--model',
        'base-b',
        '--model',
        'base-a',
        '--format',
        format,
      ]);
      expect(result.exitCode).toBeUndefined();
      expect(mocks.query).toHaveBeenCalledWith(
        expect.objectContaining({
          granularity,
          service: ['service-a', 'service-b'],
          model: ['base-a', 'base-b'],
        }),
        expect.any(Date),
        expect.any(Object),
      );
    },
  );

  it.each(['json', 'text', 'table'])(
    'passes the display name unchanged for directory resolution in %s and preserves it in the filter summary',
    async (format) => {
      mocks.query.mockResolvedValue({
        ...data,
        items: [{ ...data.items[0]!, serviceName: 'Model Inference' }],
      });
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--granularity',
        'month',
        '--service',
        'Model Inference',
        '--model',
        'qwen-plus',
        '--format',
        format,
      ]);
      expect(result.exitCode).toBeUndefined();
      expect(result.stderr).toBe('');
      expect(mocks.query).toHaveBeenCalledWith(
        expect.objectContaining({ service: 'Model Inference', model: 'qwen-plus' }),
        expect.any(Date),
        expect.any(Object),
      );
      if (format === 'json')
        expect(JSON.parse(result.stdout).items[0].serviceName).toBe('Model Inference');
      else if (format === 'text')
        expect(result.stdout).toContain('Filters: service=Model Inference, model=qwen-plus');
      else
        expect(mocks.table.mock.calls[0]?.[0].filters).toBe(
          'Filters: service=Model Inference, model=qwen-plus',
        );
    },
  );

  it.each(['json', 'text', 'table'])(
    'preserves actionable guidance in %s when a multiword service name is unknown',
    async (format) => {
      const message =
        'Unknown service name "Unknown Service". Use a service name or an exact commodity code.';
      const hint = filterDiscoveryHint('service');
      mocks.query.mockRejectedValue(
        new CliError({ code: 'INVALID_ARGUMENT', message, hint, exitCode: 4 }),
      );
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--granularity',
        'month',
        '--service',
        'Unknown Service',
        '--format',
        format,
      ]);
      expect(result.exitCode).toBe(4);
      expect(result.stdout).toBe('');
      if (format === 'json')
        expect(JSON.parse(result.stderr).error).toMatchObject({
          code: 'INVALID_ARGUMENT',
          message,
          hint,
          exit_code: 4,
        });
      else {
        expect(result.stderr).toContain(message);
        expect(result.stderr.split('\n').map((line) => line.trim())).toContain(hint);
      }
      expect(mocks.auth).toHaveBeenCalledOnce();
      expect(mocks.query).toHaveBeenCalledOnce();
      expect(mocks.filterValues).not.toHaveBeenCalled();
    },
  );

  it('resolves API service names within the same query budget and filters by exact code', async () => {
    const code = 'sfm_inference_public_cn';
    const name = 'Model Studio Model Inference';
    const api = makeMockApiClient({
      flat: async ({ action, params }) => {
        if (action === 'LoadHumanInfo')
          return { Success: true, Data: { SellerInfoDto: { Nbid: 'nbid-fixture' } } };
        if (action === 'MaasConsumeSummaryDimensionValues')
          return { Data: [{ Code: code, Name: name }] };
        expect(params?.CommodityCodes).toEqual([code]);
        return {
          Data: [
            {
              HashKey: 'one',
              BillingMonth: '2026-11',
              CommodityCode: code,
              CommodityName: name,
              BaseModel: 'qwen-plus',
              Currency: 'CNY',
              RequireAmount: '0.123456789012',
            },
          ],
          TotalCount: 1,
          MaxResults: 100,
          NextBatchToken: '',
        };
      },
    });
    mocks.query.mockImplementation((query, time, cache) =>
      getPaygBreakdown(api, query, undefined, time, cache),
    );
    const result = await runCommand(build, [
      'billing',
      'payg-breakdown',
      '--granularity',
      'month',
      '--service',
      name.toLowerCase(),
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(result.stderr).toBe('');
    const direct = await runCommand(build, [
      'billing',
      'payg-breakdown',
      '--granularity',
      'month',
      '--service',
      code,
      '--format',
      'json',
    ]);
    expect(direct.exitCode).toBeUndefined();
    expect(direct.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toEqual(JSON.parse(direct.stdout));
    expect(JSON.parse(result.stdout).items[0]).toMatchObject({
      payableAmount: '0.123456789012',
    });
    const billRequests = api.callFlatApi.mock.calls
      .map(([call]) => call)
      .filter((call) => call.action === 'MaasListConsumeSummary');
    expect(billRequests).toHaveLength(2);
    expect(billRequests[0].params).toEqual(billRequests[1].params);
    expect(
      api.callFlatApi.mock.calls.filter(
        ([call]) => call.action === 'MaasConsumeSummaryDimensionValues',
      ),
    ).toHaveLength(2);
  });

  it.each([
    { flag: '--service', value: '', dimension: 'service' },
    { flag: '--model', value: ' padded ', dimension: 'model' },
    { flag: '--api-key-id', value: '', dimension: 'api-key' },
    { flag: '--production-step', value: ' padded ', dimension: 'production-step' },
    { flag: '--fee-type', value: '', dimension: 'fee-type' },
  ])(
    'includes the matching discovery command in JSON errors for an invalid $flag without requests',
    async ({ flag, value, dimension }) => {
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--granularity',
        'day',

        flag,
        value,
        '--format',
        'json',
      ]);

      expect(result.exitCode).toBe(4);
      expect(result.stdout).toBe('');
      expect(JSON.parse(result.stderr).error).toMatchObject({
        code: 'INVALID_ARGUMENT',
        hint: filterDiscoveryHint(dimension),
        exit_code: 4,
      });
      expect(mocks.auth).not.toHaveBeenCalled();
      expect(mocks.query).not.toHaveBeenCalled();
      expect(mocks.filterValues).not.toHaveBeenCalled();
    },
  );

  it.each(['json', 'text', 'table'])(
    'shows a clear range hint for a daily query outside the last 30 days in %s',
    async (format) => {
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--granularity',
        'day',

        '--from',
        '2026-10-01',
        '--to',
        '2026-10-30',
        '--format',
        format,
      ]);
      const message =
        'Daily queries support the last 30 days or the current month (2026-10-05 to 2026-11-03, inclusive; Asia/Shanghai).';
      expect(result.exitCode).toBe(4);
      expect(result.stdout).toBe('');
      if (format === 'json') expect(JSON.parse(result.stderr).error.message).toBe(message);
      else expect(result.stderr).toContain(message);
      expect(mocks.auth).not.toHaveBeenCalled();
      expect(mocks.query).not.toHaveBeenCalled();
      expect(mocks.table).not.toHaveBeenCalled();
    },
  );

  it.each(
    [
      {
        flags: [],
        message: '--granularity is required. Use --granularity month or --granularity day.',
      },
      {
        flags: ['--granularity', 'week'],
        message: '--granularity must be month or day.',
      },
      {
        flags: ['--granularity', ''],
        message: '--granularity must be month or day.',
      },
    ].flatMap((scenario) => ['json', 'text', 'table'].map((format) => ({ ...scenario, format }))),
  )(
    'distinguishes missing and invalid granularity in $format without requests: $flags',
    async ({ flags, message, format }) => {
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        ...flags,
        '--format',
        format,
      ]);
      expect(result.exitCode).toBe(4);
      expect(result.stdout).toBe('');
      if (format === 'json')
        expect(JSON.parse(result.stderr).error).toMatchObject({
          code: 'INVALID_ARGUMENT',
          message,
          exit_code: 4,
        });
      else expect(result.stderr).toContain(message);
      expect(mocks.auth).not.toHaveBeenCalled();
      expect(mocks.query).not.toHaveBeenCalled();
      expect(mocks.table).not.toHaveBeenCalled();
    },
  );

  it.each(
    [
      ['--fee-type', 'Usage_UsageView'],
      ['--api-key-id', 'key'],
      ['--workspace-id', 'ws'],
      ['--production-step', 'inference'],
    ].flatMap((filter) =>
      [[], ['--granularity', 'month'], ['--granularity', 'week']].flatMap((granularity) =>
        ['json', 'text', 'table'].map((format) => ({ filter, granularity, format })),
      ),
    ),
  )(
    'gives a complete correction for daily detail: $filter $granularity $format',
    async ({ filter, granularity, format }) => {
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        ...filter,
        ...granularity,
        '--format',
        format,
      ]);
      const expected = `${filter[0]} is only supported for daily details. Use --granularity day.`;
      expect(result.exitCode).toBe(4);
      expect(result.stdout).toBe('');
      if (format === 'json') expect(JSON.parse(result.stderr).error.message).toBe(expected);
      else expect(result.stderr).toContain(expected);
      expect(result.stderr).not.toContain('Use month or day');
      expect(mocks.auth).not.toHaveBeenCalled();
      expect(mocks.query).not.toHaveBeenCalled();
      expect(mocks.filterValues).not.toHaveBeenCalled();
    },
  );

  it('lists only supplied daily filters in the correction', async () => {
    const result = await runCommand(build, [
      'billing',
      'payg-breakdown',
      '--fee-type',
      'Usage_UsageView',
      '--workspace-id',
      'ws',
      '--format',
      'json',
    ]);
    expect(JSON.parse(result.stderr).error.message).toBe(
      '--workspace-id, --fee-type are only supported for daily details. Use --granularity day.',
    );
    expect(result.exitCode).toBe(4);
    expect(mocks.auth).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it.each(['json', 'text', 'table'])(
    'runs the intended daily detail query in %s after applying the suggested correction',
    async (format) => {
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--fee-type',
        'Usage_UsageView',
        '--granularity',
        'day',

        '--format',
        format,
      ]);
      expect(result.exitCode).toBeUndefined();
      expect(mocks.query).toHaveBeenCalledWith(
        expect.objectContaining({ feeType: 'Usage_UsageView', granularity: 'day' }),
        expect.any(Date),
        expect.any(Object),
      );
      expect(mocks.filterValues).not.toHaveBeenCalled();
    },
  );

  it.each(['--detail', '--group-by', '--list-fee-types'])(
    'rejects the retired option %s before requests',
    async (flag) => {
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--granularity',
        'day',
        flag,
      ]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(`unknown option '${flag}'`);
      expect(mocks.auth).not.toHaveBeenCalled();
      expect(mocks.query).not.toHaveBeenCalled();
    },
  );

  it.each(
    [
      ['--granularity', 'day', '--api-key-id', ''],
      ['--granularity', 'month', '--workspace-id', 'ws'],
      ['--granularity', 'day', '--workspace-id', ''],
      ['--granularity', 'month', '--production-step', 'inference'],
      ['--granularity', 'month', '--page', '0'],
      ['--granularity', 'month', '--page', '10001'],
      ['--granularity', 'month', '--page-size', '0'],
      ['--granularity', 'month', '--page-size', '101'],
      ['--granularity', 'month', '--page', '1.5'],
      ['--granularity', 'month', '--page-size', '1.5'],
      ...['--page', '--page-size'].flatMap((flag) =>
        ['', ' ', '1\n', '1abc', '1e2', '0x10', '9007199254740993'].map((value) => [
          '--granularity',
          'month',
          flag,
          value,
        ]),
      ),
      ['--granularity', 'day', '--from', '2026-10-04'],
    ].map((flags) => ({ flags })),
  )('exits 4 before loading identity for invalid flags: $flags', async ({ flags }) => {
    const result = await runCommand(build, [
      'billing',
      'payg-breakdown',
      ...flags,
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(4);
    expect(result.stdout).toBe('');
    expect(mocks.auth).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.filterValues).not.toHaveBeenCalled();
    expect(JSON.parse(result.stderr).error.code).toBe('INVALID_ARGUMENT');
    if (flags.includes('--api-key-id'))
      expect(JSON.parse(result.stderr).error.hint).toContain('--list-filter-values api-key');
    else expect(JSON.parse(result.stderr).error.hint ?? '').not.toContain('--list-filter-values');
  });

  it.each([
    { page: '01', pageSize: '010', expectedPage: 1, expectedSize: 10 },
    { page: '10000', pageSize: '100', expectedPage: 10000, expectedSize: 100 },
  ])(
    'accepts complete decimal pagination with leading zeros and upper bounds: $page/$pageSize',
    async ({ page, pageSize, expectedPage, expectedSize }) => {
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--granularity',
        'month',
        '--page',
        page,
        '--page-size',
        pageSize,
        '--format',
        'json',
      ]);
      expect(result.exitCode).toBeUndefined();
      expect(result.stderr).toBe('');
      expect(mocks.auth).toHaveBeenCalledOnce();
      expect(mocks.query).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ page: expectedPage, pageSize: expectedSize }),
        expect.any(Date),
        expect.any(Object),
      );
    },
  );

  it('preserves the full service DTO and real zero values in one JSON object', async () => {
    const result = await runCommand(build, [
      'billing',
      'payg-breakdown',
      '--granularity',
      'month',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toEqual(data);
    expect(mocks.query).toHaveBeenCalledWith(
      expect.objectContaining({
        granularity: 'month',
        from: '2026-11',
        to: '2026-11',
        page: 1,
        pageSize: 20,
        signal: expect.any(AbortSignal),
      }),
      expect.any(Date),
      expect.any(Object),
    );
    expect(mocks.table).not.toHaveBeenCalled();
  });

  it.each(
    ['month', 'day'].flatMap((granularity) =>
      ['json', 'text', 'table'].map((format) => ({ granularity, format })),
    ),
  )(
    '$granularity in $format preserves missing values and real errors without explaining placeholders',
    async ({ granularity, format }) => {
      const incomplete: BillingPaygBreakdown = {
        ...data,
        items: [{ ...data.items[0]!, payableAmount: null }],
        diagnostics: [
          {
            api: 'MaasListConsumeSummary',
            errorCode: 'INCOMPLETE_AMOUNT',
            errorMessage: 'RequireAmount is unavailable; the monthly group amount is unknown.',
          },
          {
            api: 'internal.name.lookup',
            errorCode: 'NETWORK_ERROR',
            errorMessage: 'technical lookup failure',
          },
        ],
      };
      if (granularity === 'day') incomplete.collectionCompleteness = 'page';
      mocks.query.mockResolvedValue(incomplete);
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--granularity',
        granularity,
        '--format',
        format,
      ]);
      expect(result.exitCode).toBeUndefined();
      expect(result.stderr).toBe('');
      if (format === 'json') expect(JSON.parse(result.stdout)).toEqual(incomplete);
      else {
        if (format === 'text') {
          expect(result.stdout).toContain('—');
          expect(result.stdout).not.toMatch(/PRICE BREAKDOWN|Filtered totals/);
          expect(result.stdout).not.toContain('indicates unavailable billing information');
          expect(result.stdout).not.toMatch(
            /MaasListConsumeSummary|SavingPlanDeductListPrice|internal\.name\.lookup|technical|unknown/,
          );
        } else {
          const vm = mocks.table.mock.calls[0]?.[0];
          expect(vm.notes).toEqual([]);
          expect(vm.rows[0]).toContain('—');
          expect(vm.data).toBe(incomplete);
        }
      }
    },
  );

  it.each(['json', 'text', 'table'])(
    'does not emit diagnostics or extra notes in %s for an omitted optional deduction',
    async (format) => {
      const normal: BillingPaygBreakdown = {
        ...data,
        items: [{ ...data.items[0]!, payableAmount: '1.00' }],
        collectionCompleteness: 'page',
      };
      mocks.query.mockResolvedValue(normal);
      const result = await runCommand(build, [
        'billing',
        'payg-breakdown',
        '--granularity',
        'day',

        '--format',
        format,
      ]);
      expect(result.exitCode).toBeUndefined();
      expect(result.stderr).toBe('');
      if (format === 'json') {
        expect(JSON.parse(result.stdout)).toEqual(normal);
        expect(JSON.parse(result.stdout)).not.toHaveProperty('diagnostics');
      } else if (format === 'text') {
        expect(result.stdout).toContain('1.00');
        expect(result.stdout).not.toMatch(/PRICE BREAKDOWN|Filtered totals/);
        expect(result.stdout).not.toMatch(
          /indicates unavailable|INCOMPLETE_AMOUNT|SavingPlanDeductListPrice/,
        );
      } else {
        expect(mocks.table.mock.calls[0]?.[0].notes).toEqual([]);
        expect(mocks.table.mock.calls[0]?.[0].rows[0]).toContain('¥1.00');
      }
    },
  );

  it('prints plain text without ANSI and shows row amounts and pagination without amount totals', async () => {
    const result = await runCommand(build, [
      'billing',
      'payg-breakdown',
      '--granularity',
      'month',
      '--format',
      'text',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(result.stdout).toContain('MONTHLY PAYG BILLS');
    expect(result.stdout).toContain('0.00');
    expect(result.stdout).not.toContain('\x1b');
    expect(result.stdout).not.toContain('Filtered totals');
    expect(result.stdout.match(/Page 1/g)).toHaveLength(1);
  });

  it('renders the table statically with exact view-model amounts', async () => {
    const result = await runCommand(build, [
      'billing',
      'payg-breakdown',
      '--granularity',
      'month',
      '--format',
      'table',
    ]);
    expect(result.exitCode).toBeUndefined();
    expect(mocks.table).toHaveBeenCalledTimes(1);
    expect(mocks.table.mock.calls[0]?.[0].rows[0][3]).toBe('0.00');
  });

  it('writes only a stderr error on scan failure, without a successful page', async () => {
    const { CliError } = await import('../../../src/utils/errors.js');
    mocks.query.mockRejectedValue(
      new CliError({ code: 'PROTOCOL_ERROR', message: 'incomplete', exitCode: 1 }),
    );
    const result = await runCommand(build, [
      'billing',
      'payg-breakdown',
      '--granularity',
      'month',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr).error.code).toBe('PROTOCOL_ERROR');
    expect(mocks.table).not.toHaveBeenCalled();
  });

  it('stops on Ctrl+C, exits 130, and removes the SIGINT listener without printing late success', async () => {
    const listenerCount = process.listenerCount('SIGINT');
    mocks.query.mockImplementation(async () => {
      process.emit('SIGINT');
      return data;
    });
    const result = await runCommand(build, [
      'billing',
      'payg-breakdown',
      '--granularity',
      'month',
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(130);
    expect(result.stdout).toBe('');
    expect(process.listenerCount('SIGINT')).toBe(listenerCount);
    expect(mocks.table).not.toHaveBeenCalled();
  });
});
