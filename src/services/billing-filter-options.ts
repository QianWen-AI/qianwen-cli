import type { ApiClient } from '../api/api-client.js';
import type {
  BillingFilterDimension,
  BillingFilterOptions,
  NormalizedBillingPaygOptions,
} from '../types/billing-payg.js';
import { BILLING_FILTER_DIMENSIONS, BILLING_PAYG_SERVICE_LABELS } from '../types/billing-payg.js';
import { CliError } from '../utils/errors.js';
import {
  BillingQueryContext,
  loadBillingNbid,
  protocolError,
  queryRecord,
} from './billing-query.js';

const EMPTY_DIMENSION_VALUE = 'DIMENSION_FILTER_NULL_VALUE';
const USAGE_CODE = 'Usage';
const USAGE_VIEW_CODE = 'Usage_UsageView';

function displayFeeTypes(options: BillingFilterOptions): BillingFilterOptions {
  if (options.items.some(({ code }) => code === USAGE_CODE)) return options;
  return {
    items: options.items.map((item) =>
      item.code === USAGE_VIEW_CODE ? { ...item, code: USAGE_CODE } : item,
    ),
  };
}
/** Load filter codes from account history without querying bills or applying a date range. */
export async function getBillingFilterOptions(
  api: ApiClient,
  dimension: BillingFilterDimension,
  signal?: AbortSignal,
): Promise<BillingFilterOptions> {
  const ctx = new BillingQueryContext(signal);
  try {
    const options = await loadBillingFilterOptions(api, dimension, ctx);
    return dimension === 'LINE_ITEM_CATEGORY' ? displayFeeTypes(options) : options;
  } finally {
    ctx.close();
  }
}

/** Share identity and the original query deadline when resolving a bill filter. */
export async function loadBillingFilterOptions(
  api: ApiClient,
  dimension: BillingFilterDimension,
  ctx: BillingQueryContext,
  nbid?: string,
): Promise<BillingFilterOptions> {
  const identity = nbid ?? (await loadBillingNbid(api, ctx));
  const raw = queryRecord(
    await ctx.run((requestSignal) =>
      api.callFlatApi<unknown>({
        product: 'BssOpenAPI-V3',
        action: 'MaasConsumeSummaryDimensionValues',
        params: { DimField: dimension, ChargeTypes: ['postpaid'], Nbid: identity },
        signal: requestSignal,
      }),
    ),
  );
  if (
    !raw ||
    ('Success' in raw && raw.Success !== true) ||
    ('success' in raw && raw.success !== true) ||
    ('Code' in raw && raw.Code !== 200 && raw.Code !== '200') ||
    ('code' in raw && raw.code !== 200 && raw.code !== '200') ||
    raw.failed === true ||
    !Array.isArray(raw.Data)
  )
    throw protocolError('Billing filter options response could not be verified.');
  ctx.consumeRecords(raw.Data.length);
  const items = raw.Data.map((value: unknown) => {
    const item = queryRecord(value);
    // Some gateways return Value; the current gateway returns Code instead.
    const code = item?.Value ?? item?.Code;
    if (typeof code !== 'string' || !code.trim() || code !== code.trim())
      throw protocolError('Billing filter option has no valid exact code.');
    const name = typeof item?.Name === 'string' && item.Name.trim() ? item.Name : code;
    return { code, name };
  });
  return {
    items:
      dimension === 'BASE_MODEL' || dimension === 'API_KEY_ID'
        ? items.filter(({ code }) => code !== EMPTY_DIMENSION_VALUE)
        : items,
  };
}

/** Build a complete, copyable option hint without requiring a second command. */
export function billingFilterValueError(
  flag: string,
  values: readonly string[],
  available: BillingFilterOptions,
  message = `${flag} has unavailable values: ${values.map((value) => JSON.stringify(value)).join(', ')}.`,
): CliError {
  const lines = [
    ...new Set(
      available.items.map((item) => {
        const name =
          flag === '--service'
            ? (BILLING_PAYG_SERVICE_LABELS.get(item.code) ?? item.name)
            : item.name;
        return `  ${JSON.stringify(item.code)} (${JSON.stringify(name)})`;
      }),
    ),
  ];
  return new CliError({
    code: 'INVALID_ARGUMENT',
    message,
    exitCode: 4,
    hint: lines.length
      ? `Available values for ${flag}:\n${lines.join('\n')}`
      : `No available values for ${flag} on this account.`,
  });
}

/** Share the bill identity and deadline; cached directories belong to this command only. */
export async function validateBillingPaygFilters(
  api: ApiClient,
  options: NormalizedBillingPaygOptions,
  ctx: BillingQueryContext,
  resolveService: (value: string, available: BillingFilterOptions) => string,
  cache = new Map<BillingFilterDimension, BillingFilterOptions>(),
  nbid?: string,
): Promise<string | undefined> {
  for (const [key, flag, selector] of [
    ['service', '--service', 'service'],
    ['model', '--model', 'model'],
    ['feeType', '--fee-type', 'fee-type'],
    ['productionStep', '--production-step', 'production-step'],
  ] as const) {
    ctx.throwIfStopped();
    const value = options[key];
    if (value === undefined) continue;
    const dimension = BILLING_FILTER_DIMENSIONS[selector];
    let available = cache.get(dimension);
    if (!available) {
      nbid ??= await loadBillingNbid(api, ctx);
      available = await loadBillingFilterOptions(api, dimension, ctx, nbid);
      cache.set(dimension, available);
    }
    ctx.throwIfStopped();
    const values = typeof value === 'string' ? [value] : value;
    const codes = new Set(available.items.map((item) => item.code));
    const resolved = values.map((item) => {
      if (key === 'service') return resolveService(item, available);
      if (
        key === 'feeType' &&
        item === USAGE_CODE &&
        !codes.has(USAGE_CODE) &&
        codes.has(USAGE_VIEW_CODE)
      )
        return USAGE_VIEW_CODE;
      return item;
    });
    const unavailable = values.filter((_, index) => !codes.has(resolved[index]!));
    if (unavailable.length)
      throw billingFilterValueError(
        flag,
        unavailable,
        key === 'feeType' ? displayFeeTypes(available) : available,
      );
    const unique = [...new Set(resolved)];
    options[key] = typeof value === 'string' ? unique[0]! : unique;
  }
  return nbid;
}
