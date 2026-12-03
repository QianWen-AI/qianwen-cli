import {
  collectBillingPaygRows,
  loadBillingPaygRowsPage,
  type BillingPaygPageCache,
  billingPaygBillId as billId,
} from './billing-payg-collection.js';
import type { ApiClient, CallEnvelopeApiOptions } from '../api/api-client.js';
import type {
  BillingPaygBreakdown,
  BillingPaygDayItem,
  BillingPaygDiagnostic,
  BillingPaygFilter,
  BillingPaygMonthItem,
  BillingPaygNameKind,
  BillingPaygNameMetadata,
  BillingPaygOptions,
  BillingFilterSelector,
  BillingFilterOptions,
  BillingFilterDimension,
  BillingPaygValue,
  NormalizedBillingPaygOptions,
} from '../types/billing-payg.js';
import { BILLING_FINE_TUNE_NAME_API, BILLING_MEMORY_NAME_API } from '../types/billing-payg.js';
import {
  BILLING_PAYG_SERVICE_LABELS,
  BILLING_PAYG_SERVICE_ALIASES,
  BILLING_PAYG_SERVICE_LEGACY_ALIASES,
} from '../types/billing-payg.js';
import { CliError } from '../utils/errors.js';
import { site } from '../site.js';
import {
  BillingQueryContext,
  type BillingQueryBudget,
  loadBillingNbid,
  protocolError,
  queryRecord,
  safeQueryDiagnostic,
  safeQueryError,
  strictAmount,
  strictCurrency,
  sumQueryAmounts,
  subtractQueryAmounts,
  throwIfBillingCancelled,
} from './billing-query.js';
import {
  billingFilterValueError,
  loadBillingFilterOptions,
  validateBillingPaygFilters,
} from './billing-filter-options.js';

const LIST_ACTION = 'MaasListConsumeSummary';
const WORKSPACE_API = 'zeldaEasy.bailian-dash-workspace.space.listWorkspaces4Agent';
const KEY_API = 'zeldaEasy.bailian-dash-workspace.api-key.listApiKeys4Agent';
const KNOWLEDGE_API = 'zeldaEasy.broadscope-bailian.rag-knowledgebase.detail';
/** Domestic console aliases and object classifications verified against its PAYG views. */
export const DEFAULT_BILLING_PAYG_NAME_METADATA: BillingPaygNameMetadata = {
  serviceAliases: BILLING_PAYG_SERVICE_ALIASES,
  objectKinds: new Map([
    ['sfm_ragserviceinstance_public_cn', 'knowledgebase'],
    ['agent_memory_public_cn', 'memory'],
  ]),
  objectKindPrefixes: new Map([['sfm_training', 'finetune']]),
};
const DAY_MS = 86_400_000;
const AMOUNT_FIELDS = {
  listPrice: 'ListPrice',
  subscriptionDeduction: 'SavingPlanDeductListPrice',
  discountAmount: 'PromotionAmount',
  couponAmount: 'CouponAmount',
  payableAmount: 'RequireAmount',
} as const;
type AmountField = keyof typeof AMOUNT_FIELDS;
type BillRow = Record<string, unknown>;

interface NameLookupResult<T> {
  value: T;
  diagnostics: BillingPaygDiagnostic[];
}

interface BillingPaygNameCache {
  tenants: Map<string, Promise<NameLookupResult<Map<string, BillingWorkspaceScope>>>>;
  objects: Map<string, Promise<NameLookupResult<string | null>>>;
  keyLists: Map<string, Promise<NameLookupResult<Map<string, string | null>>>>;
}

function createNameCache(): BillingPaygNameCache {
  return { tenants: new Map(), objects: new Map(), keyLists: new Map() };
}

async function cachedNameLookup<T>(
  ctx: BillingQueryContext,
  cache: Map<string, Promise<NameLookupResult<T>>>,
  key: string,
  diagnostics: BillingPaygDiagnostic[],
  load: (issues: BillingPaygDiagnostic[]) => Promise<T>,
): Promise<T> {
  let pending = cache.get(key);
  if (!pending) {
    pending = (async () => {
      const issues: BillingPaygDiagnostic[] = [];
      const value = await load(issues);
      // A page deadline must not leave an incomplete lookup cached for subsequent pages.
      if (
        ctx.signal.reason instanceof CliError &&
        ctx.signal.reason.exitCode === 3 &&
        issues.some((issue) => issue.errorCode === 'NETWORK_ERROR')
      )
        cache.delete(key);
      return { value, diagnostics: issues };
    })();
    cache.set(key, pending);
  }
  const result = await pending;
  for (const issue of result.diagnostics) {
    if (
      !diagnostics.some(
        (entry) =>
          entry.api === issue.api &&
          entry.errorCode === issue.errorCode &&
          entry.errorMessage === issue.errorMessage,
      )
    )
      diagnostics.push(issue);
  }
  return result.value;
}

/** Command-owned collection; no account data survives the interactive session. */
export interface BillingPaygCollectionCache {
  key?: string;
  rows?: BillRow[];
  dayPages?: BillingPaygPageCache;
  nbid?: string;
  api?: ApiClient;
  metadata?: BillingPaygNameMetadata;
  budget?: BillingQueryBudget;
  names?: BillingPaygNameCache;
  filterOptions?: {
    api: ApiClient;
    nbid?: string;
    metadata: BillingPaygNameMetadata;
    options: Map<BillingFilterDimension, BillingFilterOptions>;
  };
}

const FILTER_DISCOVERY_DIMENSIONS = new Map<string, BillingFilterSelector>([
  ['--service', 'service'],
  ['--model', 'model'],
  ['--api-key-id', 'api-key'],
  ['--production-step', 'production-step'],
  ['--fee-type', 'fee-type'],
]);

function invalidArgError(message: string, dimension?: BillingFilterSelector): CliError {
  return new CliError({
    code: 'INVALID_ARGUMENT',
    message,
    exitCode: 4,
    ...(dimension
      ? {
          hint: `Run: ${site.cliName} billing payg-breakdown --list-filter-values ${dimension} to view available codes and names.`,
        }
      : {}),
  });
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function dateText(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

function validDate(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
    dateText(Date.parse(`${value}T00:00:00Z`)) === value
  );
}

function validMonth(value: string): boolean {
  return /^\d{4}-\d{2}$/.test(value) && validDate(`${value}-01`);
}

function isKnownServiceCode(value: string, metadata: BillingPaygNameMetadata): boolean {
  return Boolean(
    metadata.serviceAliases?.has(value) ||
    (metadata === DEFAULT_BILLING_PAYG_NAME_METADATA &&
      (BILLING_PAYG_SERVICE_LABELS.has(value) ||
        BILLING_PAYG_SERVICE_LEGACY_ALIASES.some(([code]) => code === value))),
  );
}

/** Exact account codes take precedence over names, including static display aliases. */
function resolveServiceFilter(
  value: string,
  metadata: BillingPaygNameMetadata,
  options?: BillingFilterOptions,
): string {
  if (options?.items.some((item) => item.code === value)) return value;
  if (!options && isKnownServiceCode(value, metadata)) return value;
  const matches = [
    ...new Set(
      [
        ...(metadata.serviceAliases ?? []),
        ...(metadata === DEFAULT_BILLING_PAYG_NAME_METADATA ? BILLING_PAYG_SERVICE_LABELS : []),
        ...(metadata === DEFAULT_BILLING_PAYG_NAME_METADATA
          ? BILLING_PAYG_SERVICE_LEGACY_ALIASES
          : []),
        ...(options?.items.map((item) => [item.code, item.name] as const) ?? []),
      ]
        .filter(
          ([code, name]) =>
            (!options || options.items.some((item) => item.code === code)) &&
            name.trim().toLowerCase() === value.toLowerCase(),
        )
        .map(([code]) => code),
    ),
  ];
  if (matches.length > 1) {
    if (options)
      throw billingFilterValueError(
        '--service',
        [value],
        options,
        `The service name ${JSON.stringify(value)} matches multiple services. Use an exact service commodity code.`,
      );
    throw invalidArgError(
      'This service name matches multiple services. Use an exact service commodity code.',
      'service',
    );
  }
  if (matches.length === 1) return matches[0]!;
  // The caller checks unresolved values against the account directory.
  if (options) return value;
  if (/^\S+$/u.test(value)) return value;
  throw invalidArgError(
    `Unknown service name "${value}". Use a service name or an exact commodity code.`,
    'service',
  );
}

function normalizeFilter(
  value: BillingPaygFilter,
  flag: string,
  metadata: BillingPaygNameMetadata,
  deferServiceNames = false,
): BillingPaygFilter {
  const values = typeof value === 'string' ? [value] : value;
  if (!values.length || values.some((item) => !text(item) || item !== item.trim()))
    throw invalidArgError(
      flag === '--service'
        ? '--service must be a non-empty service name or commodity code without outer whitespace.'
        : `${flag} must be a non-empty exact identifier without outer whitespace.`,
      FILTER_DISCOVERY_DIMENSIONS.get(flag),
    );
  const normalized = [
    ...new Set(
      values.map((item) =>
        flag === '--service' && !deferServiceNames ? resolveServiceFilter(item, metadata) : item,
      ),
    ),
  ];
  return typeof value === 'string' ? normalized[0]! : normalized;
}

/** Reject local flag errors before identity requests; account names can be deferred to lookup. */
export function validateBillingPaygOptions(
  options: BillingPaygOptions,
  now = new Date(),
  metadata: BillingPaygNameMetadata = DEFAULT_BILLING_PAYG_NAME_METADATA,
  deferServiceNames = false,
): NormalizedBillingPaygOptions {
  const dailyFilters = (
    [
      [options.apiKeyId, '--api-key-id'],
      [options.workspaceId, '--workspace-id'],
      [options.feeType, '--fee-type'],
      [options.productionStep, '--production-step'],
    ] as const
  )
    .filter(([value]) => value !== undefined)
    .map(([, flag]) => flag);
  if (dailyFilters.length && options.granularity !== 'day')
    throw invalidArgError(
      `${dailyFilters.join(', ')} ${dailyFilters.length === 1 ? 'is' : 'are'} only supported for daily details. Use --granularity day.`,
    );
  if (options.granularity === undefined)
    throw invalidArgError(
      '--granularity is required. Use --granularity month or --granularity day.',
    );
  if (options.granularity !== 'month' && options.granularity !== 'day')
    throw invalidArgError('--granularity must be month or day.');
  const day = options.granularity === 'day';
  const filters: Partial<BillingPaygOptions> = {};
  for (const [key, flag] of [
    ['service', '--service'],
    ['model', '--model'],
    ['apiKeyId', '--api-key-id'],
    ['feeType', '--fee-type'],
    ['productionStep', '--production-step'],
  ] as const) {
    const value = options[key];
    if (value !== undefined)
      filters[key] = normalizeFilter(value, flag, metadata, deferServiceNames);
  }
  if (
    options.workspaceId !== undefined &&
    (!text(options.workspaceId) || options.workspaceId !== options.workspaceId.trim())
  )
    throw invalidArgError(
      '--workspace-id must be a non-empty exact identifier without outer whitespace.',
    );
  const page = options.page ?? 1;
  const pageSize = options.pageSize ?? 20;
  if (!Number.isSafeInteger(page) || page < 1)
    throw invalidArgError('--page must be a positive integer.');
  if (page > 10000) throw invalidArgError('--page must be an integer between 1 and 10000.');
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100)
    throw invalidArgError('--page-size must be an integer between 1 and 100.');
  const today = dateText(now.getTime() + 8 * 3_600_000);
  const currentMonth = today.slice(0, 7);
  const firstMonth = dateText(
    Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 12, 1),
  ).slice(0, 7);
  const from =
    options.from ??
    (day
      ? options.to === undefined
        ? `${currentMonth}-01`
        : dateText(Date.parse(today) - 29 * DAY_MS)
      : currentMonth);
  const to = options.to ?? (day ? today : currentMonth);
  const lower = day
    ? [dateText(Date.parse(today) - 29 * DAY_MS), `${currentMonth}-01`].sort()[0]!
    : firstMonth;
  const upper = day ? today : currentMonth;
  if (!(day ? validDate(from) && validDate(to) : validMonth(from) && validMonth(to)))
    throw invalidArgError(
      day ? 'Dates must be valid YYYY-MM-DD values.' : 'Months must be valid YYYY-MM values.',
    );
  if (from < lower || from > upper || to < lower || to > upper)
    throw invalidArgError(
      day
        ? `Daily queries support the last 30 days or the current month (${lower} to ${upper}, inclusive; Asia/Shanghai).`
        : `Monthly queries only support the last 12 months, including this month (${lower} to ${upper}).`,
    );
  if (from > to) throw invalidArgError('--from must not be later than --to.');
  return {
    ...options,
    ...filters,
    from,
    to,
    page,
    pageSize,
    ...(!day ? { groupBy: 'service,model' } : {}),
  };
}

function diagnostic(
  list: BillingPaygDiagnostic[],
  code: string,
  message: string,
  api = LIST_ACTION,
): void {
  if (
    !list.some(
      (item) => item.api === api && item.errorCode === code && item.errorMessage === message,
    )
  )
    list.push({ api, errorCode: code, errorMessage: message });
}

function rawValue(value: unknown): BillingPaygValue {
  if (typeof value === 'string') return text(value);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  return typeof value === 'boolean' ? value : null;
}

function quantity(value: unknown): string | number | null {
  return (typeof value === 'number' || typeof value === 'string') && strictAmount(value) !== null
    ? value
    : null;
}

function serviceName(row: BillRow, metadata: BillingPaygNameMetadata): string | null {
  const code = text(row.CommodityCode) ?? text(row.ProductCode);
  return (
    (code ? text(metadata.serviceAliases?.get(code)) : null) ??
    text(row.CommodityName) ??
    text(row.ProductName) ??
    code
  );
}

/** Keep historical machine aliases separate from the frontend's display policy. */
function serviceDisplayName(row: BillRow, metadata: BillingPaygNameMetadata): string | null {
  const code = text(row.CommodityCode) ?? text(row.ProductCode);
  return (
    BILLING_PAYG_SERVICE_LABELS.get(code ?? '') ??
    (metadata !== DEFAULT_BILLING_PAYG_NAME_METADATA
      ? serviceName(row, metadata)
      : (text(row.CommodityName) ?? text(row.ProductName) ?? code))
  );
}

function projectDay(
  row: BillRow,
  diagnostics: BillingPaygDiagnostic[],
  metadata: BillingPaygNameMetadata,
): BillingPaygDayItem {
  const month = text(row.BillingMonth);
  const normalizedMonth =
    month && validMonth(month) && month === text(row.BillingDate)?.slice(0, 7) ? month : null;
  if (normalizedMonth === null)
    diagnostic(
      diagnostics,
      'INCOMPLETE_BILLING_MONTH',
      'The bill month is unavailable or inconsistent with its bill date.',
    );
  const amounts = Object.fromEntries(
    Object.entries(AMOUNT_FIELDS).map(([field, source]) => {
      const raw = row[source];
      const value = strictAmount(raw);
      // The optional deduction may be absent; a supplied malformed amount is still anomalous.
      const optionalDeductionAbsent =
        field === 'subscriptionDeduction' &&
        (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === ''));
      if (value === null && !optionalDeductionAbsent)
        diagnostic(
          diagnostics,
          'INCOMPLETE_AMOUNT',
          `${source} is unavailable; its filtered total remains unknown.`,
        );
      return [field, value];
    }),
  ) as Record<AmountField, string | null>;
  const currency = strictCurrency(row.Currency);
  if (currency === null)
    diagnostic(
      diagnostics,
      'INCOMPLETE_CURRENCY',
      'Some bill currencies are unavailable; those records are not combined with another currency.',
    );
  if (Object.values(amounts).every((value) => value !== null)) {
    const expected = subtractQueryAmounts(
      amounts.listPrice!,
      sumQueryAmounts([
        amounts.subscriptionDeduction!,
        amounts.discountAmount!,
        amounts.couponAmount!,
      ]),
    );
    if (sumQueryAmounts([expected]) !== sumQueryAmounts([amounts.payableAmount!]))
      diagnostic(
        diagnostics,
        'AMOUNT_RECONCILIATION',
        'The price components do not reconcile; the backend payable amount is retained.',
      );
  }
  const name = serviceName(row, metadata);
  return {
    billItemId: billId(row),
    billingMonth: normalizedMonth,
    billDate: text(row.BillingDate),
    serviceName: name,
    serviceDisplayName: serviceDisplayName(row, metadata),
    model: text(row.ModelName) ?? text(row.BaseModel),
    tokenType: rawValue(row.MaasTokenType),
    ...(text(row.MaasTokenTypeName) ? { tokenTypeName: text(row.MaasTokenTypeName)! } : {}),
    usageQuantity: quantity(row.BillQuantity),
    usageUnit: text(row.StepQuantityUnit),
    workspaceName: text(row.WorkSpaceName),
    apiKeyDescription: text(row.ApiKeyDescription),
    apiKeyId: text(row.ApiKeyId),
    feeType: text(row.LineItemCategory),
    feeTypeName: text(row.LineItemCategoryName),
    contextLength: rawValue(row.MaasContextLength),
    thinkingEnable: rawValue(row.MaasThinkingMode),
    inferenceType: rawValue(row.MaasInferenceType),
    jobName: text(row.JobName),
    productionSteps: text(row.MaasTypeName),
    ...(text(row.MaasType) ? { productionStepCode: text(row.MaasType)! } : {}),
    region: text(row.RegionName),
    ...amounts,
    currency,
    usageType: text(row.BillingItemName) ?? text(row.BillingItemCode),
    taskOrLibraryId: text(row.JobId),
    taskOrLibraryName: text(row.JobName),
    autoModelMode: rawValue(row.AgentMode),
    duration: quantity(row.ChargeDuration),
    durationUnit: text(row.ChargeDurationUnit),
  };
}

function amountTotal(values: Array<string | null>): string | null {
  return values.some((value) => value === null)
    ? null
    : strictAmount(sumQueryAmounts(values as string[]));
}

function aggregateMonths(
  rows: BillRow[],
  diagnostics: BillingPaygDiagnostic[],
  metadata: BillingPaygNameMetadata,
): BillingPaygMonthItem[] {
  const groups = new Map<string, { item: BillingPaygMonthItem; amounts: Array<string | null> }>();
  for (const row of rows) {
    const month = text(row.BillingMonth);
    const code = text(row.CommodityCode) ?? text(row.ProductCode);
    const baseModel = text(row.BaseModel);
    const currency = strictCurrency(row.Currency);
    if (!month || !code || !currency)
      throw protocolError('Monthly PAYG grouping identities could not be verified.');
    const key = JSON.stringify([month, code, baseModel, currency]);
    const amount = strictAmount(row.RequireAmount);
    if (amount === null)
      diagnostic(
        diagnostics,
        'INCOMPLETE_AMOUNT',
        'RequireAmount is unavailable; the monthly group amount is unknown.',
      );
    const existing = groups.get(key);
    if (existing) {
      existing.amounts.push(amount);
    } else
      groups.set(key, {
        item: {
          billingMonth: month,
          serviceName: serviceName(row, metadata),
          serviceDisplayName: serviceDisplayName(row, metadata),
          model: baseModel,
          currency,
          payableAmount: null,
        },
        amounts: [amount],
      });
  }
  // The console preserves monthly API order; stable sort keeps each group's first occurrence.
  return [...groups.values()]
    .sort((a, b) => b.item.billingMonth!.localeCompare(a.item.billingMonth!))
    .map((group) => ({ ...group.item, payableAmount: amountTotal(group.amounts) }));
}

const completeSnapshots = new WeakMap<BillingPaygBreakdown, BillingPaygBreakdown>();

/** Slice the collected monthly snapshot without fetching another bill page. */
export function pageBillingPaygSnapshot(
  snapshot: BillingPaygBreakdown,
  page: number,
  pageSize: number,
): BillingPaygBreakdown {
  if (snapshot.collectionCompleteness === 'page') {
    if (snapshot.pagination.page === page && snapshot.pagination.pageSize === pageSize)
      return snapshot;
    throw protocolError('Daily PAYG pages must be loaded from the billing service.');
  }
  const complete = completeSnapshots.get(snapshot) ?? snapshot;
  if (
    complete.collectionCompleteness !== 'complete' ||
    complete.items.length !== complete.pagination.totalCount
  )
    throw protocolError('PAYG pagination requires a verified complete snapshot.');
  const result: BillingPaygBreakdown = {
    ...snapshot,
    items: complete.items.slice((page - 1) * pageSize, page * pageSize),
    pagination: {
      page,
      pageSize,
      totalCount: complete.items.length,
      hasMore: page * pageSize < complete.items.length,
    },
  };
  completeSnapshots.set(result, complete);
  return result;
}

async function optionalEnvelope(
  api: ApiClient,
  ctx: BillingQueryContext,
  diagnostics: BillingPaygDiagnostic[],
  options: Omit<CallEnvelopeApiOptions, 'signal'>,
): Promise<unknown> {
  try {
    if (!ctx.reserveNameRequest()) {
      diagnostic(
        diagnostics,
        'NAME_BUDGET',
        'The name lookup budget was reached; names remain unknown.',
        options.api,
      );
      return null;
    }
    const result = await ctx.runOptional((signal) =>
      api.callEnvelopeApi<unknown>({ ...options, signal }),
    );
    const record = queryRecord(result);
    if (
      record &&
      (('success' in record && record.success !== true) ||
        ('Success' in record && record.Success !== true))
    )
      throw protocolError('Name lookup did not confirm business success.');
    return result;
  } catch (error) {
    ctx.throwIfCancelled();
    diagnostics.push(safeQueryDiagnostic(options.api, error));
    return null;
  }
}

function consumeNameRecords(
  ctx: BillingQueryContext,
  count: number,
  diagnostics: BillingPaygDiagnostic[],
  api: string,
): boolean {
  try {
    ctx.consumeRecords(count, { optional: true });
    return true;
  } catch (error) {
    ctx.throwIfCancelled();
    diagnostics.push(safeQueryDiagnostic(api, error));
    return false;
  }
}

function tenantNumber(value: unknown): number | null {
  const candidate =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value)
        ? Number(value)
        : NaN;
  return Number.isSafeInteger(candidate) && candidate > 0 ? candidate : null;
}

function keyId(value: unknown): string | null {
  if (typeof value === 'number')
    return Number.isSafeInteger(value) && value >= 0 ? String(value) : null;
  return text(value);
}

function objectKind(
  row: BillRow,
  metadata: BillingPaygNameMetadata,
): BillingPaygNameKind | undefined {
  // Only CommodityCode is authoritative for the console's task/library classification.
  const commodity = text(row.CommodityCode);
  if (!commodity) return undefined;
  return (
    metadata.objectKinds?.get(commodity) ??
    [...(metadata.objectKindPrefixes ?? [])].find(([prefix]) => commodity.startsWith(prefix))?.[1]
  );
}

interface BillingWorkspaceScope {
  tenant: number;
  isDefault: boolean;
}

async function trustedWorkspaces(
  api: ApiClient,
  ctx: BillingQueryContext,
  diagnostics: BillingPaygDiagnostic[],
): Promise<Map<string, BillingWorkspaceScope>> {
  const workspaces = new Map<string, BillingWorkspaceScope>();
  let collected = 0;
  const seen = new Set<string>();
  let expectedTotal: number | undefined;
  for (let pageNo = 1; pageNo <= 50; pageNo += 1) {
    const raw = queryRecord(
      await optionalEnvelope(api, ctx, diagnostics, {
        api: WORKSPACE_API,
        data: { pageNo, pageSize: 200 },
      }),
    );
    const rows = raw?.data ?? raw?.items;
    if (!raw || !Array.isArray(rows) || rows.length > 200) {
      diagnostic(diagnostics, 'NAME_UNAVAILABLE', 'Workspace list is incomplete.', WORKSPACE_API);
      return new Map();
    }
    if (!consumeNameRecords(ctx, rows.length, diagnostics, WORKSPACE_API)) return new Map();
    const totalValue = raw.totalCount ?? raw.total;
    const total =
      typeof totalValue === 'number' && Number.isSafeInteger(totalValue) && totalValue >= 0
        ? totalValue
        : undefined;
    if (expectedTotal !== undefined && total !== expectedTotal) {
      diagnostic(
        diagnostics,
        'NAME_IDENTITY_CONFLICT',
        'Workspace list changed during name lookup.',
        WORKSPACE_API,
      );
      return new Map();
    }
    expectedTotal = total;
    const previousSize = seen.size;
    for (const value of rows) {
      const row = queryRecord(value);
      const id = text(row?.workspaceId) ?? text(row?.id);
      const tenant = tenantNumber(row?.tenantId);
      if (id) seen.add(id);
      if (!id || tenant === null) continue;
      const previous = workspaces.get(id);
      if (previous && previous.tenant !== tenant) {
        diagnostic(
          diagnostics,
          'NAME_IDENTITY_CONFLICT',
          'Workspace tenant mapping has conflicting identities.',
          WORKSPACE_API,
        );
        return new Map();
      }
      workspaces.set(id, {
        tenant,
        isDefault: (row?.isDefault ?? row?.defaultAgent) === true,
      });
    }
    collected += rows.length;
    if (total !== undefined && total < collected) return new Map();
    const complete = total !== undefined ? collected === total : rows.length < 200;
    if (seen.size === previousSize && (rows.length > 0 || !complete)) {
      diagnostic(
        diagnostics,
        'NAME_UNAVAILABLE',
        'Workspace pagination made no identity progress.',
        WORKSPACE_API,
      );
      return new Map();
    }
    if (complete) return workspaces;
  }
  diagnostic(diagnostics, 'NAME_UNAVAILABLE', 'Workspace list is incomplete.', WORKSPACE_API);
  return new Map();
}

async function loadKeyDescriptions(
  api: ApiClient,
  ctx: BillingQueryContext,
  tenant: number,
  diagnostics: BillingPaygDiagnostic[],
): Promise<Map<string, string | null>> {
  const descriptions = new Map<string, string | null>();
  const conflicts = new Set<string>();
  let received = 0;
  let expectedTotal: number | undefined;
  for (let pageNo = 1; pageNo <= 50; pageNo += 1) {
    const root = queryRecord(
      await optionalEnvelope(api, ctx, diagnostics, {
        api: KEY_API,
        data: { pageNo, pageSize: 100 },
        switchAgent: tenant,
      }),
    );
    const keys = root?.items ?? root?.data;
    if (!Array.isArray(keys) || keys.length > 100) {
      diagnostic(diagnostics, 'NAME_UNAVAILABLE', 'API Key list is incomplete.', KEY_API);
      return new Map<string, string | null>();
    }
    if (!consumeNameRecords(ctx, keys.length, diagnostics, KEY_API))
      return new Map<string, string | null>();
    const totalValue = root?.total ?? root?.totalCount;
    const total =
      typeof totalValue === 'number' && Number.isSafeInteger(totalValue) && totalValue >= 0
        ? totalValue
        : undefined;
    if (expectedTotal !== undefined && total !== expectedTotal) {
      diagnostic(
        diagnostics,
        'NAME_IDENTITY_CONFLICT',
        'API Key list changed during name lookup.',
        KEY_API,
      );
      return new Map<string, string | null>();
    }
    expectedTotal = total;
    const previousSize = descriptions.size;
    for (const value of keys) {
      const record = queryRecord(value);
      const id = keyId(record?.id);
      if (!id || conflicts.has(id)) continue;
      const description = text(record?.description);
      if (descriptions.has(id) && descriptions.get(id) !== description) {
        conflicts.add(id);
        descriptions.set(id, null);
        diagnostic(
          diagnostics,
          'NAME_IDENTITY_CONFLICT',
          'An API Key ID has conflicting descriptions.',
          KEY_API,
        );
      } else descriptions.set(id, description);
    }
    received += keys.length;
    if (total !== undefined && total < received) return new Map<string, string | null>();
    const complete = total !== undefined ? received === total : keys.length < 100;
    if (descriptions.size === previousSize && (keys.length > 0 || !complete)) {
      diagnostic(
        diagnostics,
        'NAME_UNAVAILABLE',
        'API Key pagination made no identity progress.',
        KEY_API,
      );
      return new Map<string, string | null>();
    }
    if (complete) return descriptions;
  }
  diagnostic(diagnostics, 'NAME_UNAVAILABLE', 'API Key list is incomplete.', KEY_API);
  return new Map<string, string | null>();
}

export async function getBillingApiKeyFilterOptions(
  api: ApiClient,
  signal?: AbortSignal,
): Promise<BillingFilterOptions> {
  const ctx = new BillingQueryContext(signal);
  try {
    const options = await loadBillingFilterOptions(api, 'API_KEY_ID', ctx);
    if (!options.items.length) return options;
    const diagnostics: BillingPaygDiagnostic[] = [];
    const workspaces = await trustedWorkspaces(api, ctx, diagnostics);
    const defaults = [...workspaces.values()].filter(({ isDefault }) => isDefault);
    if (defaults.length !== 1) return options;
    const descriptions = await loadKeyDescriptions(api, ctx, defaults[0].tenant, diagnostics);
    return {
      items: options.items.map((item) => {
        const description = descriptions.get(item.code);
        return description ? { ...item, description } : item;
      }),
    };
  } finally {
    ctx.close();
  }
}

function resultRecord(value: unknown): BillRow | null {
  const root = queryRecord(value);
  return queryRecord(root?.data) ?? root;
}

function needsNameLookup(item: BillingPaygDayItem): boolean {
  return Boolean(
    (!item.apiKeyDescription && item.apiKeyId) || (!item.taskOrLibraryName && item.taskOrLibraryId),
  );
}

/** Only verified product classifications can select the task/library protocol. */
export async function enrichBillingPaygPage(
  api: ApiClient,
  ctx: BillingQueryContext,
  page: BillingPaygDayItem[],
  rows: BillRow[],
  diagnostics: BillingPaygDiagnostic[],
  metadata: BillingPaygNameMetadata = DEFAULT_BILLING_PAYG_NAME_METADATA,
  sources?: ReadonlyMap<BillingPaygDayItem, BillRow>,
  names: BillingPaygNameCache = createNameCache(),
): Promise<void> {
  const pending = page.filter(needsNameLookup);
  if (!pending.length) return;
  const rawById = new Map<string, BillRow | null>();
  for (const row of rows) {
    const id = billId(row);
    rawById.set(id, rawById.has(id) ? null : row);
  }
  // Public IDs retain their legacy values; use the projected row's source when namespaces collide.
  const sourceFor = (item: BillingPaygDayItem) =>
    sources?.get(item) ?? rawById.get(item.billItemId);
  const workspaceIds = new Set(
    pending
      .map((item) => text(sourceFor(item)?.WorkSpaceId))
      .filter((id): id is string => id !== null),
  );
  const tenants = workspaceIds.size
    ? await cachedNameLookup(ctx, names.tenants, 'workspaces', diagnostics, (issues) =>
        trustedWorkspaces(api, ctx, issues),
      )
    : new Map<string, BillingWorkspaceScope>();
  const lookup = (
    workspace: string,
    tenant: number,
    kind: 'key' | BillingPaygNameKind,
    id: string,
  ): Promise<string | null> => {
    const key = JSON.stringify([workspace, tenant, kind, id]);
    return cachedNameLookup(ctx, names.objects, key, diagnostics, async (diagnostics) => {
      if (kind === 'key') {
        const scope = JSON.stringify([workspace, tenant]);
        const descriptions = await cachedNameLookup(
          ctx,
          names.keyLists,
          scope,
          diagnostics,
          (issues) => loadKeyDescriptions(api, ctx, tenant, issues),
        );
        return descriptions.get(id) ?? null;
      }
      const result = await optionalEnvelope(
        api,
        ctx,
        diagnostics,
        kind === 'finetune'
          ? {
              api: BILLING_FINE_TUNE_NAME_API,
              dataMode: 'input',
              data: { jobId: id, page: 1, itemsPerPage: 1 },
              switchAgent: tenant,
            }
          : kind === 'knowledgebase'
            ? {
                api: KNOWLEDGE_API,
                data: { knowledgeBaseId: id },
                switchAgent: tenant,
              }
            : {
                api: BILLING_MEMORY_NAME_API,
                dataMode: 'request',
                data: { memoryLibraryId: id },
                switchAgent: tenant,
              },
      );
      const record = resultRecord(result);
      const count =
        kind === 'finetune' && Array.isArray(record?.records)
          ? record.records.length
          : record
            ? 1
            : 0;
      if (
        !consumeNameRecords(
          ctx,
          count,
          diagnostics,
          kind === 'finetune'
            ? BILLING_FINE_TUNE_NAME_API
            : kind === 'knowledgebase'
              ? KNOWLEDGE_API
              : BILLING_MEMORY_NAME_API,
        )
      )
        return null;
      if (kind === 'finetune') {
        const records = record?.records;
        const found = Array.isArray(records)
          ? records.map(queryRecord).find((item) => text(item?.jobId) === id)
          : null;
        return text(found?.jobName);
      }
      const resultId =
        text(record?.knowledgeBaseId) ?? text(record?.memoryLibraryId) ?? text(record?.id);
      if (resultId && resultId !== id) return null;
      return text(record?.name) ?? text(record?.knowledgeBaseName) ?? text(record?.libraryName);
    });
  };
  await Promise.all(
    pending.map(async (item) => {
      const raw = sourceFor(item);
      if (!raw) {
        diagnostic(
          diagnostics,
          'NAME_IDENTITY_UNAVAILABLE',
          'The bill item source is ambiguous; names remain unknown.',
        );
        return;
      }
      const workspace = text(raw.WorkSpaceId);
      const tenant = workspace ? tenants.get(workspace)?.tenant : undefined;
      if (!workspace || tenant === undefined) {
        diagnostic(
          diagnostics,
          'NAME_IDENTITY_UNAVAILABLE',
          'A trusted workspace tenant is unavailable; names remain unknown.',
        );
        return;
      }
      if (!item.apiKeyDescription && item.apiKeyId)
        item.apiKeyDescription = await lookup(workspace, tenant, 'key', item.apiKeyId);
      if (!item.taskOrLibraryName && item.taskOrLibraryId) {
        const kind = objectKind(raw, metadata);
        if (kind) {
          item.taskOrLibraryName = await lookup(workspace, tenant, kind, item.taskOrLibraryId);
          if (kind === 'finetune' && !item.jobName) item.jobName = item.taskOrLibraryName;
        } else
          diagnostic(
            diagnostics,
            'NAME_PRODUCT_UNCLASSIFIED',
            'The product object type is unverified; no task or library API was guessed.',
          );
      }
      if (
        (!item.apiKeyDescription && item.apiKeyId) ||
        (!item.taskOrLibraryName && item.taskOrLibraryId)
      )
        diagnostic(
          diagnostics,
          'NAME_UNAVAILABLE',
          'Some descriptions or object names could not be resolved.',
        );
    }),
  );
}

export async function getPaygBreakdown(
  api: ApiClient,
  input: BillingPaygOptions,
  metadata: BillingPaygNameMetadata = DEFAULT_BILLING_PAYG_NAME_METADATA,
  validationTime = new Date(),
  collection?: BillingPaygCollectionCache,
): Promise<BillingPaygBreakdown> {
  const options = validateBillingPaygOptions(input, validationTime, metadata, true);
  const { page: _page, pageSize: _pageSize, signal: _signal, ...filters } = options;
  const key = JSON.stringify(filters);
  const cachedRows =
    collection?.key === key && collection.api === api && collection.metadata === metadata
      ? collection.rows
      : undefined;
  let ctx: BillingQueryContext | undefined;
  const names = cachedRows && collection?.names ? collection.names : createNameCache();
  const diagnostics: BillingPaygDiagnostic[] = [];
  try {
    throwIfBillingCancelled(options.signal);
    if (options.granularity === 'day') {
      const sameClient = collection?.api === api && collection.metadata === metadata;
      ctx = new BillingQueryContext(options.signal, sameClient ? collection.budget : undefined);
      ctx.throwIfStopped();
      const nbid =
        sameClient && collection.nbid ? collection.nbid : await loadBillingNbid(api, ctx);
      const cached = collection?.filterOptions;
      const directories =
        cached?.api === api && cached.metadata === metadata && cached.nbid === nbid
          ? cached.options
          : new Map<BillingFilterDimension, BillingFilterOptions>();
      const dayNames =
        sameClient && collection.nbid === nbid && collection.key === key && collection.names
          ? collection.names
          : createNameCache();
      const pages = sameClient && collection.nbid === nbid ? (collection.dayPages ?? {}) : {};
      if (collection) {
        collection.key = key;
        delete collection.rows;
        collection.api = api;
        collection.metadata = metadata;
        collection.nbid = nbid;
        collection.dayPages = pages;
        collection.budget = ctx.budget;
        collection.names = dayNames;
        collection.filterOptions = { api, metadata, nbid, options: directories };
      }
      await validateBillingPaygFilters(
        api,
        options,
        ctx,
        (value, available) => resolveServiceFilter(value, metadata, available),
        directories,
        nbid,
      );
      const { rows, totalCount } = await loadBillingPaygRowsPage(api, ctx, options, nbid, pages);
      ctx.throwIfStopped();
      const daySources = new Map<BillingPaygDayItem, BillRow>();
      const items = rows.map((row) => {
        const item = projectDay(row, diagnostics, metadata);
        daySources.set(item, row);
        return item;
      });
      const result: BillingPaygBreakdown = {
        region:
          rows.length && rows.every((row) => text(row.RegionName) === text(rows[0].RegionName))
            ? text(rows[0].RegionName)
            : null,
        period: { from: options.from, to: options.to },
        items,
        pagination: {
          page: options.page,
          pageSize: options.pageSize,
          totalCount,
          hasMore: options.page * options.pageSize < totalCount,
        },
        collectionCompleteness: 'page',
      };
      if (items.some(needsNameLookup))
        await enrichBillingPaygPage(
          api,
          ctx,
          items,
          rows,
          diagnostics,
          metadata,
          daySources,
          dayNames,
        );
      throwIfBillingCancelled(options.signal);
      if (diagnostics.length) result.diagnostics = diagnostics;
      return result;
    }
    let rows = cachedRows;
    if (!rows) {
      ctx = new BillingQueryContext(options.signal);
      ctx.throwIfStopped();
      const cached = collection?.filterOptions;
      const directories =
        cached?.api === api && cached.metadata === metadata
          ? cached.options
          : new Map<BillingFilterDimension, BillingFilterOptions>();
      if (collection) collection.filterOptions = { api, metadata, options: directories };
      const nbid = await validateBillingPaygFilters(
        api,
        options,
        ctx,
        (value, available) => resolveServiceFilter(value, metadata, available),
        directories,
      );
      rows = await collectBillingPaygRows(api, ctx, options, nbid);
      ctx.throwIfStopped();
      if (collection) {
        collection.key = key;
        collection.rows = rows;
        collection.api = api;
        collection.metadata = metadata;
        collection.budget = ctx.budget;
        collection.names = names;
      }
    }
    const items = aggregateMonths(rows, diagnostics, metadata);
    const snapshot: BillingPaygBreakdown = {
      // Preserve the response region before monthly aggregation removes row metadata.
      region:
        rows.length && rows.every((row) => text(row.RegionName) === text(rows[0].RegionName))
          ? text(rows[0].RegionName)
          : null,
      period: { from: options.from, to: options.to },
      items,
      pagination: {
        page: 1,
        pageSize: items.length || options.pageSize,
        totalCount: items.length,
        hasMore: false,
      },
      collectionCompleteness: 'complete',
    };
    const result = pageBillingPaygSnapshot(snapshot, options.page, options.pageSize);
    throwIfBillingCancelled(options.signal);
    if (diagnostics.length) result.diagnostics = diagnostics;
    return result;
  } catch (error) {
    throw safeQueryError(error);
  } finally {
    ctx?.close();
  }
}
