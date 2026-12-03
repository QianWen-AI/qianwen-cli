/** Raw PAYG collection and addressed pages shared by billing projections. */
import type { ApiClient } from '../api/api-client.js';
import type { NormalizedBillingPaygOptions } from '../types/billing-payg.js';
import {
  BillingQueryContext,
  loadBillingNbid,
  protocolError,
  queryRecord,
} from './billing-query.js';
type BillRow = Record<string, unknown>;
const LIST_ACTION = 'MaasListConsumeSummary';
function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function validDate(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
function stableContent(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableContent).join(',')}]`;
  const record = queryRecord(value);
  if (record)
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableContent(record[key])}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

export function billingPaygBillIdentity(row: BillRow): string {
  const hash = text(row.HashKey);
  const ots = text(row.OtsKey);
  if (!hash && !ots) throw protocolError('PAYG bill item has no stable identity.');
  return hash ? `hash:${hash}` : `ots:${ots}`;
}

function checkRowScope(row: BillRow, options: NormalizedBillingPaygOptions, month?: string): void {
  if (month && text(row.BillingMonth) !== month)
    throw protocolError('PAYG bill month does not match the requested scope.');
  if (options.granularity === 'day') {
    const date = text(row.BillingDate);
    if (!date || !validDate(date) || date < options.from || date > options.to)
      throw protocolError('PAYG bill date does not match the requested scope.');
  }
  // Fee selectors are not row identities: the console sends them unchanged,
  // while returned LineItemCategory values can use a different representation.
  for (const [requested, actual, label] of [
    [options.service, text(row.CommodityCode) ?? text(row.ProductCode), 'service'],
    [options.model, text(row.BaseModel), 'base model'],
    [options.workspaceId, text(row.WorkSpaceId), 'workspace'],
    [options.apiKeyId, text(row.ApiKeyId), 'API Key ID'],
    [options.productionStep, text(row.MaasType), 'production step'],
  ] as const) {
    if (
      requested !== undefined &&
      (actual === null ||
        !(typeof requested === 'string' ? [requested] : requested).includes(actual))
    )
      throw protocolError(
        `PAYG ${label} filter could not be verified against returned identities.`,
      );
  }
}

async function scanBills(
  api: ApiClient,
  ctx: BillingQueryContext,
  params: BillRow,
  options: NormalizedBillingPaygOptions,
  month?: string,
): Promise<BillRow[]> {
  const rows = new Map<string, BillRow>();
  const identities = new Map<string, string>();
  const contents = new Map<string, string>();
  const tokens = new Set<string>();
  const seenKeys = new Set<string>();
  const pageSize = 100;
  let token: string | undefined;
  let total: number | undefined;

  async function request(currentPage: number, keys?: string[]): Promise<BillRow> {
    const raw = queryRecord(
      await ctx.run((signal) =>
        api.callFlatApi<unknown>({
          product: 'BssOpenAPI-V3',
          action: LIST_ACTION,
          params: {
            ...params,
            CurrentPage: currentPage,
            ...(token ? { NextBatchToken: token } : {}),
            ...(keys?.length ? { PrimaryKeys: keys } : {}),
          },
          signal,
        }),
      ),
    );
    if (
      !raw ||
      ('Success' in raw && raw.Success !== true) ||
      ('Code' in raw && raw.Code !== 200 && raw.Code !== '200') ||
      !Array.isArray(raw.Data) ||
      !Number.isSafeInteger(raw.TotalCount) ||
      Number(raw.TotalCount) < 0 ||
      raw.MaxResults !== pageSize ||
      raw.Data.length > pageSize ||
      (raw.NextToken != null &&
        (typeof raw.NextToken !== 'string' || (!keys && raw.NextToken !== ''))) ||
      (raw.NextBatchToken != null && typeof raw.NextBatchToken !== 'string') ||
      (raw.PrimaryKeys != null &&
        (!Array.isArray(raw.PrimaryKeys) ||
          raw.PrimaryKeys.some((key) => typeof key !== 'string' || !key.trim())))
    )
      throw protocolError('PAYG batch response or pagination mode could not be verified.');
    if (total !== undefined && total !== raw.TotalCount)
      throw protocolError('PAYG total count changed during collection.');
    total = Number(raw.TotalCount);
    if (keys && raw.Data.length !== keys.length)
      throw protocolError('PAYG addressed page did not return the requested record count.');
    ctx.consumeRecords(raw.Data.length);
    for (const value of raw.Data) {
      const row = queryRecord(value);
      if (!row) throw protocolError('PAYG bill item is not an object.');
      checkRowScope(row, options, month);
      const hash = text(row.HashKey);
      const ots = text(row.OtsKey);
      const id = billingPaygBillIdentity(row);
      const aliases = [hash ? `hash:${hash}` : null, ots ? `ots:${ots}` : null].filter(
        (value): value is string => value !== null,
      );
      const knownIds = new Set(
        aliases.map((alias) => identities.get(alias)).filter((value) => value !== undefined),
      );
      if (knownIds.size > 1 || (knownIds.size === 1 && !knownIds.has(id)))
        throw protocolError('PAYG bill identities have conflicting associations.');
      const content = stableContent(row);
      if (contents.has(id) && contents.get(id) !== content)
        throw protocolError('PAYG bill identity returned conflicting contents.');
      for (const alias of aliases) identities.set(alias, id);
      contents.set(id, content);
      rows.set(id, row);
    }
    if (rows.size > total)
      throw protocolError('PAYG collection exceeded the declared record count.');
    return raw;
  }

  // The console advances tokens only after consuming all five pages of a batch.
  for (let firstPage = 1; ; firstPage += 5) {
    const previousCount = rows.size;
    const first = await request(firstPage);
    const next =
      typeof first.NextBatchToken === 'string' && first.NextBatchToken !== ''
        ? first.NextBatchToken
        : undefined;
    const keys = first.PrimaryKeys ?? [];
    if (
      !Array.isArray(keys) ||
      (next !== undefined && keys.length === 0) ||
      keys.length > pageSize * 5 ||
      keys.some((key) => typeof key !== 'string' || !key.trim()) ||
      new Set(keys).size !== keys.length ||
      keys.some((key) => seenKeys.has(key)) ||
      (keys.length > 0 && (first.Data as unknown[]).length !== Math.min(pageSize, keys.length))
    )
      throw protocolError('PAYG batch primary keys could not be verified.');
    // Keys are opaque gateway addresses; do not infer them from HashKey or OtsKey.
    for (const key of keys) seenKeys.add(key);
    for (let offset = pageSize; offset < keys.length; offset += pageSize)
      await request(firstPage + offset / pageSize, keys.slice(offset, offset + pageSize));
    if (next && (tokens.has(next) || rows.size === previousCount || rows.size === total))
      throw protocolError('PAYG batch token repeated or collection made no progress.');
    if (!next) {
      if (rows.size !== total)
        throw protocolError('PAYG collection ended without the declared complete record count.');
      break;
    }
    tokens.add(next);
    token = next;
  }
  return [...rows.values()];
}

function commonBillParams(options: NormalizedBillingPaygOptions, nbid: string): BillRow {
  return {
    Nbid: nbid,
    ChargeTypes: ['postpaid'],
    Console: true,
    ...(options.service
      ? {
          CommodityCodes: typeof options.service === 'string' ? [options.service] : options.service,
          CommodityCodeFilter: 'IN',
        }
      : {}),
    ...(options.model
      ? { BaseModels: typeof options.model === 'string' ? [options.model] : options.model }
      : {}),
    ...(options.apiKeyId
      ? { ApiKeyIds: typeof options.apiKeyId === 'string' ? [options.apiKeyId] : options.apiKeyId }
      : {}),
    ...(options.workspaceId ? { WorkSpaceIds: [options.workspaceId] } : {}),
    ...(options.feeType
      ? {
          LineItemCategories:
            typeof options.feeType === 'string' ? [options.feeType] : options.feeType,
        }
      : {}),
    ...(options.productionStep
      ? {
          MaasTypes:
            typeof options.productionStep === 'string'
              ? [options.productionStep]
              : options.productionStep,
        }
      : {}),
  };
}

interface BillingPaygRowsPage {
  rows: BillRow[];
  totalCount: number;
}

interface BillingPaygPageScope {
  batches: Map<number, BillingPaygRowsPage & { keys: string[] }>;
  pages: Map<number, BillingPaygRowsPage>;
  identities: Map<string, string>;
  contents: Map<string, string>;
  positions: Map<string, number>;
  batchKeys: Set<string>;
  totalCount?: number;
}

/** Command-owned addresses are isolated by client, account, scope and transport page size. */
export interface BillingPaygPageCache {
  api?: ApiClient;
  scopes?: Map<string, BillingPaygPageScope>;
}

export async function loadBillingPaygRowsPage(
  api: ApiClient,
  ctx: BillingQueryContext,
  options: NormalizedBillingPaygOptions,
  nbid?: string,
  cache: BillingPaygPageCache = {},
): Promise<{ rows: Record<string, unknown>[]; totalCount: number }> {
  ctx.throwIfStopped();
  if (options.granularity !== 'day')
    throw protocolError('Addressed PAYG pages are only supported for daily details.');
  const pageSize = options.pageSize;
  const params = {
    ...commonBillParams(options, nbid ?? (await loadBillingNbid(api, ctx))),
    MaxResults: pageSize,
    Granularity: 'DAILY',
    SortName: 'BillingDate',
    SortOrder: 'DESC',
    StartBillingDate: options.from,
    EndBillingDate: options.to,
  };
  const key = stableContent(params);
  if (cache.api !== api) {
    cache.api = api;
    cache.scopes = new Map();
  }
  cache.scopes ??= new Map();
  let scope = cache.scopes.get(key);
  if (!scope) {
    scope = {
      batches: new Map(),
      pages: new Map(),
      identities: new Map(),
      contents: new Map(),
      positions: new Map(),
      batchKeys: new Set(),
    };
    cache.scopes.set(key, scope);
  }
  const state = scope;
  const cached = state.pages.get(options.page);
  if (cached) return { rows: [...cached.rows], totalCount: cached.totalCount };
  const batchStart = Math.floor((options.page - 1) / 5) * 5 + 1;
  const expectedLength = (total: number, page: number, count = pageSize) =>
    Math.min(count, Math.max(0, total - (page - 1) * pageSize));

  async function request(
    page: number,
    keys?: string[],
  ): Promise<BillingPaygRowsPage & { keys: string[] }> {
    const raw = queryRecord(
      await ctx.run((signal) =>
        api.callFlatApi<unknown>({
          product: 'BssOpenAPI-V3',
          action: LIST_ACTION,
          params: { ...params, CurrentPage: page, ...(keys ? { PrimaryKeys: keys } : {}) },
          signal,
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
      !Array.isArray(raw.Data) ||
      !Number.isSafeInteger(raw.TotalCount) ||
      Number(raw.TotalCount) < 0 ||
      raw.MaxResults !== pageSize ||
      (raw.NextToken != null &&
        (typeof raw.NextToken !== 'string' || (!keys && raw.NextToken !== ''))) ||
      (raw.NextBatchToken != null && typeof raw.NextBatchToken !== 'string')
    )
      throw protocolError('PAYG page response or pagination mode could not be verified.');
    const addresses = raw.PrimaryKeys;
    let totalCount = Number(raw.TotalCount);
    // An empty later batch can report zero even when the filter has matching bills.
    if (
      !keys &&
      page > 1 &&
      totalCount === 0 &&
      raw.Data.length === 0 &&
      (addresses == null || (Array.isArray(addresses) && addresses.length === 0))
    )
      totalCount = state.totalCount ?? (await loadBatch(1)).totalCount;
    if (state.totalCount !== undefined && state.totalCount !== totalCount)
      throw protocolError('PAYG total count changed during page collection.');
    const pageLength = expectedLength(totalCount, page);
    const batchLength = expectedLength(totalCount, keys ? batchStart : page, pageSize * 5);
    if (raw.Data.length !== pageLength || (keys && keys.length !== pageLength))
      throw protocolError('PAYG page did not return the declared record count.');
    if (
      (addresses != null &&
        (!Array.isArray(addresses) ||
          addresses.some((address) => typeof address !== 'string' || !address.trim()) ||
          new Set(addresses).size !== addresses.length ||
          (keys
            ? addresses.length !== pageLength && addresses.length !== batchLength
            : addresses.length !== batchLength &&
              !(addresses.length === 0 && batchLength <= pageSize)))) ||
      (!keys && addresses == null && batchLength > pageSize) ||
      (!keys &&
        Array.isArray(addresses) &&
        addresses.some((address) => state.batchKeys.has(address)))
    )
      throw protocolError('PAYG page primary keys could not be verified.');
    ctx.consumeRecords(raw.Data.length);
    const identities = new Map(state.identities);
    const contents = new Map(state.contents);
    const positions = new Map(state.positions);
    const rows = raw.Data.map((value: unknown, index: number) => {
      const row = queryRecord(value);
      if (!row) throw protocolError('PAYG bill item is not an object.');
      checkRowScope(row, options);
      const hash = text(row.HashKey);
      const ots = text(row.OtsKey);
      const id = billingPaygBillIdentity(row);
      const aliases = [hash ? `hash:${hash}` : null, ots ? `ots:${ots}` : null].filter(
        (alias): alias is string => alias !== null,
      );
      const knownIds = new Set(
        aliases.map((alias) => identities.get(alias)).filter((known) => known !== undefined),
      );
      if (knownIds.size > 1 || (knownIds.size === 1 && !knownIds.has(id)))
        throw protocolError('PAYG bill identities have conflicting associations.');
      const content = stableContent(row);
      if (contents.has(id) && contents.get(id) !== content)
        throw protocolError('PAYG bill identity returned conflicting contents.');
      const position = (page - 1) * pageSize + index;
      if (positions.has(id) && positions.get(id) !== position)
        throw protocolError('PAYG bill identity appeared at conflicting page positions.');
      for (const alias of aliases) identities.set(alias, id);
      contents.set(id, content);
      positions.set(id, position);
      return row;
    });
    state.identities = identities;
    state.contents = contents;
    state.positions = positions;
    state.totalCount = totalCount;
    const returnedKeys = (addresses as string[] | null | undefined) ?? [];
    if (!keys) for (const address of returnedKeys) state.batchKeys.add(address);
    return { rows, totalCount, keys: returnedKeys };
  }

  async function loadBatch(page: number): Promise<BillingPaygRowsPage & { keys: string[] }> {
    const cachedBatch = state.batches.get(page);
    if (cachedBatch) return cachedBatch;
    const batch = await request(page);
    state.batches.set(page, batch);
    state.pages.set(page, { rows: batch.rows, totalCount: batch.totalCount });
    return batch;
  }

  const batch = await loadBatch(batchStart);
  if (options.page === batchStart) return { rows: [...batch.rows], totalCount: batch.totalCount };
  if (expectedLength(batch.totalCount, options.page) === 0) {
    const empty = { rows: [], totalCount: batch.totalCount };
    state.pages.set(options.page, empty);
    return empty;
  }
  // Batch keys are opaque addresses, not bill identities; target responses never replace them.
  const offset = (options.page - batchStart) * pageSize;
  const addressed = await request(options.page, batch.keys.slice(offset, offset + pageSize));
  const result = { rows: addressed.rows, totalCount: addressed.totalCount };
  state.pages.set(options.page, result);
  return { ...result, rows: [...result.rows] };
}

/** Callers validate their own supported date ranges; collection never widens the scope. */
export async function collectBillingPaygRows(
  api: ApiClient,
  ctx: BillingQueryContext,
  options: NormalizedBillingPaygOptions,
  nbid?: string,
): Promise<BillRow[]> {
  const common = {
    ...commonBillParams(options, nbid ?? (await loadBillingNbid(api, ctx))),
    MaxResults: 100,
  };
  if (options.granularity === 'day')
    return scanBills(
      api,
      ctx,
      {
        ...common,
        Granularity: 'DAILY',
        SortName: 'BillingDate',
        SortOrder: 'DESC',
        StartBillingDate: options.from,
        EndBillingDate: options.to,
      },
      options,
    );
  const rows: BillRow[] = [];
  for (let month = options.from; month <= options.to; ) {
    rows.push(
      ...(await scanBills(
        api,
        ctx,
        { ...common, Granularity: 'MONTHLY', BillingMonth: month },
        options,
        month,
      )),
    );
    const [year, number] = month.split('-').map(Number);
    month = new Date(Date.UTC(year!, number!, 1)).toISOString().slice(0, 7);
  }
  return rows;
}
export function billingPaygBillId(row: BillRow): string {
  const id = text(row.HashKey) ?? text(row.OtsKey);
  if (!id) throw protocolError('PAYG bill item has no stable identity.');
  return id;
}
