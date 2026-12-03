import type { ApiClient } from '../api/api-client.js';
import type {
  ListOrdersOptions,
  OrderDetail,
  OrderSeatEntry,
  SubscriptionDiagnostic,
  SubscriptionOrder,
  SubscriptionOrders,
} from '../types/subscription.js';
import { TOKENPLAN_SOLO_ADDON_COMMODITY } from '../types/api-routes.js';
import { site } from '../site.js';
import { CliError } from '../utils/errors.js';
import { GatewayBusinessError } from '../api/request-adapter.js';
import {
  BillingQueryContext,
  loadBillingNbid,
  protocolError,
  queryRecord,
  safeQueryDiagnostic,
  strictAmount,
  strictCurrency,
  subtractQueryAmounts,
} from './billing-query.js';

type RecordValue = Record<string, unknown>;
interface QuerySession {
  identity: Promise<string>;
  details: Map<string, Promise<RecordValue>>;
  detailRequests: number;
}
const sessions = new WeakMap<BillingQueryContext, QuerySession>();

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function identifier(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return text(value);
}

function decoded(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function valueOf(value: unknown): unknown {
  const record = queryRecord(decoded(value));
  return record ? (record.value ?? record.Value ?? record.code ?? record.Code) : decoded(value);
}

function nameOf(value: unknown): string | null {
  const record = queryRecord(decoded(value));
  return text(record?.name ?? record?.Name ?? record?.label) ?? text(valueOf(value));
}

function quantity(value: unknown): number | null {
  const raw = valueOf(value);
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !/^\d+$/.test(raw))) return null;
  const count = Number(raw);
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

function isoTime(value: unknown): string | null {
  if (typeof value === 'string') {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/.test(value))
      return null;
    const calendarDay = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
    if (
      !Number.isFinite(calendarDay.getTime()) ||
      calendarDay.toISOString().slice(0, 10) !== value.slice(0, 10)
    )
      return null;
  }
  if (typeof value !== 'string' && (typeof value !== 'number' || !Number.isSafeInteger(value)))
    return null;
  const stamp = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(stamp) && Math.abs(stamp) <= 8.64e15
    ? new Date(stamp).toISOString()
    : null;
}

function invalidOrderId(): CliError {
  return new CliError({
    code: 'INVALID_ARGUMENT',
    message: '--order-id is invalid. Use a valid order ID containing 1-19 digits.',
    exitCode: 4,
  });
}

function assertBusiness(raw: unknown, action: string): RecordValue {
  const record = queryRecord(raw);
  if (
    action === 'QueryOrderList' &&
    (record?.Code === 'InvalidOrderId' || record?.code === 'InvalidOrderId')
  )
    throw invalidOrderId();
  if (
    !record ||
    record.Success === false ||
    (record.Code !== undefined &&
      !['200', 'SUCCESS', 'Success', 'OK'].includes(String(record.Code)))
  )
    throw protocolError(`${action} response could not be verified.`);
  return record;
}

function diagnostic(code: string, message: string, api = 'QueryOrderList'): SubscriptionDiagnostic {
  return { api, errorCode: code, errorMessage: message };
}

/** Parse only publicly supported commercial fields; no raw response enters a DTO. */
function commercialFields(
  raw: RecordValue,
  diagnostics: SubscriptionDiagnostic[],
  api = 'QueryOrderList',
  supplemental = false,
): Pick<
  SubscriptionOrder,
  | 'transactionType'
  | 'paymentStatus'
  | 'createdAt'
  | 'paidAt'
  | 'listPrice'
  | 'discountAmount'
  | 'couponAmount'
  | 'payableAmount'
  | 'priceHidden'
  | 'listPriceCurrency'
  | 'paymentCurrency'
> {
  const hidden = priceIsHidden(raw);
  const absent = (value: unknown): boolean =>
    value == null || (typeof value === 'string' && !value.trim());
  // Details supplement verified list amounts; omitted detail fields are not data failures.
  const needsDiagnostic = (value: unknown): boolean => !absent(value) || (!hidden && !supplemental);
  const money = (key: string): string | null => {
    const amount = strictAmount(raw[key]);
    if (amount === null && needsDiagnostic(raw[key]))
      diagnostics.push(diagnostic('INCOMPLETE_FIELDS', `Order ${key} is unknown.`, api));
    return hidden ? null : amount;
  };
  const trade = money('TradeAmount');
  const tax = money('SettTaxAmount');
  const paymentCurrency = strictCurrency(raw.SettCurrency);
  const listPriceCurrency = strictCurrency(raw.Currency ?? raw.SettCurrency);
  const type = text(raw.OrderType);
  const status = text(raw.OrderStatus ?? raw.Status);
  if (!paymentCurrency && needsDiagnostic(raw.SettCurrency))
    diagnostics.push(diagnostic('INCOMPLETE_FIELDS', 'Order settlement currency is unknown.', api));
  return {
    transactionType: type
      ? ({ BUY: 'purchase', RENEW: 'renew', UPGRADE: 'upgrade', REFUND: 'refund' }[type] ?? type)
      : null,
    paymentStatus: status
      ? ({ PAID: 'paid', UNPAID: 'unpaid', CANCELED: 'canceled' }[status] ?? status)
      : null,
    createdAt: isoTime(raw.GmtCreate),
    paidAt: status === 'UNPAID' ? null : isoTime(raw.GmtPay),
    listPrice: money('OriginalAmount'),
    discountAmount: money('DiscountAmount'),
    couponAmount: money('CouponAmount'),
    payableAmount:
      trade !== null && tax !== null && paymentCurrency ? subtractQueryAmounts(trade, tax) : null,
    priceHidden: hidden,
    ...(listPriceCurrency !== paymentCurrency ? { listPriceCurrency } : {}),
    paymentCurrency,
  };
}

function parseOrder(raw: RecordValue, diagnostics: SubscriptionDiagnostic[]): SubscriptionOrder {
  const orderId = identifier(raw.OrderId);
  if (!orderId) throw protocolError('An order has no stable order identity.');
  const fields = commercialFields(raw, diagnostics);
  const order: SubscriptionOrder = {
    orderId,
    orderType: text(raw.OrderType) ?? '',
    orderTime: text(raw.GmtCreate ?? raw.GmtPay ?? raw.OrderTime) ?? '',
    amount: fields.priceHidden
      ? '****'
      : strictAmount(raw.PayAmount) === null
        ? ''
        : String(raw.PayAmount).trim(),
    ...((strictCurrency(raw.Currency) ?? strictCurrency(raw.SettCurrency))
      ? { currency: (strictCurrency(raw.Currency) ?? strictCurrency(raw.SettCurrency))! }
      : {}),
    status: text(raw.OrderStatus ?? raw.Status) ?? '',
    subscriptionName: text(raw.CommodityName),
    planOrSeatName: null,
    billingTerm: null,
    ...fields,
  };
  const { addon, basePlan } = classifyCommodity(raw);
  return enrichDetail(
    order,
    raw,
    order.orderType === 'REFUND',
    addon,
    basePlan,
    false,
    diagnostics,
  );
}

function classifyCommodity(raw: RecordValue): { addon: boolean; basePlan: boolean } {
  return {
    addon:
      raw.CommodityCode === TOKENPLAN_SOLO_ADDON_COMMODITY ||
      raw.CommodityCode === site.features.tokenPlanCommodityCodes.addon,
    basePlan: [
      site.features.tokenPlanCommodityCodes.teams,
      site.features.tokenPlanCommodityCodes.soloBuy,
      site.features.tokenPlanCommodityCodes.personal,
    ].includes(String(raw.CommodityCode)),
  };
}

function features(raw: RecordValue): RecordValue {
  return queryRecord(decoded(raw.FeaturesMap)) ?? {};
}

function orderLineValues(value: unknown): unknown {
  const record = queryRecord(value);
  if (!record) return value;
  const singleLine = [
    'InstanceId',
    'InstanceIds',
    'ProductPurchases',
    'InstanceComponents',
    'FeaturesMap',
    'NeedHidePriceAndButton',
  ].some((field) => Object.hasOwn(record, field));
  return singleLine ? record : Object.values(record);
}

function priceIsHidden(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(priceIsHidden);
  const record = queryRecord(value);
  if (!record) return false;
  return (
    Boolean(record.NeedHidePriceAndButton) ||
    ['Items', 'OrderLines', 'ProductPurchases'].some((key) =>
      priceIsHidden(key === 'OrderLines' ? orderLineValues(record[key]) : record[key]),
    )
  );
}

function specifications(raw: RecordValue): unknown {
  return decoded(features(raw).TOKEN_PLAN_SUBSCRIPTION_SPEC);
}

/** Each console group contains code/name/value properties; legacy groups contain field keys. */
function specificationRecords(value: unknown, groupKey: string): RecordValue[] {
  const parsed = decoded(value);
  if (Array.isArray(parsed)) {
    const properties = parsed
      .map(queryRecord)
      .filter(
        (record): record is RecordValue =>
          record !== null &&
          ['plan_type', 'seat_num', 'subscription_type'].includes(
            String(record.code ?? record.Code),
          ),
      );
    if (properties.length)
      return [
        Object.fromEntries(
          properties.map((record) => [String(record.code ?? record.Code), record]),
        ),
      ];
    return parsed.flatMap((entry) => specificationRecords(entry, groupKey));
  }
  const record = queryRecord(parsed);
  if (!record) return [];
  return record[groupKey] !== undefined
    ? specificationRecords(record[groupKey], groupKey)
    : [record];
}

function seatTypeValue(value: unknown): string | null {
  const record = queryRecord(decoded(value));
  // Property Code identifies the field, not the seat type; only Value can associate instances.
  const raw =
    (record?.code ?? record?.Code) === 'plan_type'
      ? (record?.value ?? record?.Value)
      : valueOf(value);
  return text(raw)?.toLowerCase() ?? null;
}

function seatSpecifications(value: unknown): OrderSeatEntry[] {
  return specificationRecords(value, 'subscription_spec').flatMap((record) => {
    const code = seatTypeValue(record.plan_type);
    if (!code) return [];
    return [
      {
        seatType: code,
        seatName: nameOf(record.plan_type),
        quantity: quantity(record.seat_num),
        instanceIds: null,
      },
    ];
  });
}

function hasIncompleteSeatSpecifications(value: unknown): boolean {
  return specificationRecords(value, 'subscription_spec').some(
    (record) =>
      (Object.hasOwn(record, 'plan_type') || Object.hasOwn(record, 'seat_num')) &&
      (!seatTypeValue(record.plan_type) || quantity(record.seat_num) === null),
  );
}

function individualPlanNames(value: unknown): string[] {
  const parsed = decoded(value);
  if (Array.isArray(parsed)) return parsed.flatMap(individualPlanNames);
  const record = queryRecord(parsed);
  const types = decoded(record?.subscription_type);
  if (Array.isArray(types))
    return types.flatMap((entry) => {
      const property = queryRecord(entry);
      const name =
        (property?.code ?? property?.Code) === 'subscription_type' ? nameOf(property) : null;
      return name ? [name] : [];
    });
  const name = nameOf(types);
  return name ? [name] : [];
}

function collectInstances(raw: RecordValue): { all: string[]; byType: Map<string, Set<string>> } {
  const all = new Set<string>();
  const byType = new Map<string, Set<string>>();
  const visit = (input: unknown, inheritedType?: string, inferSpecifications = false): void => {
    if (Array.isArray(input)) {
      input.forEach((entry) => visit(entry, inheritedType, inferSpecifications));
      return;
    }
    const record = queryRecord(input);
    if (!record) return;
    const components = decoded(record.InstanceComponents);
    let componentType = seatTypeValue(queryRecord(components)?.plan_type);
    if (Array.isArray(components)) {
      for (const input of components) {
        const part = queryRecord(input);
        if (
          !part ||
          !['plan_type', 'subscription_spec'].includes(String(part.ComponentCode ?? part.Code))
        )
          continue;
        const property = Array.isArray(part.Properties)
          ? part.Properties.map(queryRecord).find((entry) => entry?.Code === 'plan_type')
          : null;
        const type = seatTypeValue(property?.Value ?? part.Value ?? part.ComponentValue);
        if (type) {
          componentType = type;
          break;
        }
      }
    }
    const ids = [
      record.InstanceId,
      ...(Array.isArray(record.InstanceIds) ? record.InstanceIds : []),
    ]
      .map(identifier)
      .filter((id): id is string => id !== null);
    const spec = seatSpecifications(specifications(record));
    const type =
      seatTypeValue(record.plan_type) ??
      componentType ??
      ((inferSpecifications || (record !== raw && ids.length > 0)) &&
      spec.length === 1 &&
      !hasIncompleteSeatSpecifications(specifications(record))
        ? spec[0].seatType
        : undefined) ??
      inheritedType;
    for (const id of ids) {
      all.add(id);
      if (type) {
        const set = byType.get(type) ?? new Set<string>();
        set.add(id);
        byType.set(type, set);
      }
    }
    for (const key of ['OrderLines', 'ProductPurchases', 'InstanceComponents']) {
      visit(
        key === 'OrderLines' ? orderLineValues(record[key]) : record[key],
        type,
        inferSpecifications,
      );
    }
  };
  visit(raw);
  // A single order specification can identify untyped instances only when no explicit type exists.
  if (byType.size === 0) visit(raw, undefined, true);
  return { all: [...all], byType };
}

function enrichDetail(
  order: SubscriptionOrder,
  raw: RecordValue,
  refund: boolean,
  addon: boolean,
  basePlan: boolean,
  showDetail: boolean,
  diagnostics: SubscriptionDiagnostic[],
  originalSpec?: unknown,
  api = 'QueryOrderList',
): SubscriptionOrder {
  const spec = specifications(raw);
  let entries = seatSpecifications(spec);
  if (refund) {
    // Each type shares one set of refunded instances, regardless of repeated specification rows.
    const byType = new Map<string, OrderSeatEntry>();
    for (const entry of entries) {
      const previous = byType.get(entry.seatType);
      byType.set(
        entry.seatType,
        previous ? { ...previous, seatName: previous.seatName ?? entry.seatName } : entry,
      );
    }
    entries = [...byType.values()];
  }
  const incompleteSpec = hasIncompleteSeatSpecifications(spec);
  const instances = collectInstances(raw);
  const typedIds = new Set([...instances.byType.values()].flatMap((ids) => [...ids]));
  // An untyped instance may belong to any specified type, so typed IDs are only a partial count.
  const hasUntypedInstances = typedIds.size > 0 && instances.all.some((id) => !typedIds.has(id));
  const knownSeatNames = new Map(
    seatSpecifications(originalSpec)
      .filter((entry) => entry.seatName !== null)
      .map((entry) => [entry.seatType, entry.seatName]),
  );
  const seats = entries.map((entry) => {
    const ids =
      instances.byType.get(entry.seatType) ??
      (entries.length === 1 &&
      !incompleteSpec &&
      instances.byType.size === 0 &&
      instances.all.length
        ? new Set(instances.all)
        : undefined);
    return {
      ...entry,
      seatName: knownSeatNames.get(entry.seatType) ?? entry.seatName,
      instanceIds: ids ? [...ids] : null,
      quantity: refund ? (ids && !hasUntypedInstances ? ids.size : null) : entry.quantity,
    };
  });
  const individualName = individualPlanNames(spec).join(', ') || null;
  if (
    (basePlan && (incompleteSpec || (spec != null && !seats.length && !individualName))) ||
    seats.some((entry) => entry.quantity === null)
  ) {
    const issue = diagnostic(
      'INCOMPLETE_FIELDS',
      'Order specifications or seat quantities could not be verified.',
      api,
    );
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
  const names = seats.map(
    (entry) =>
      `${entry.seatName ?? entry.seatType}${entry.quantity === null ? '' : ` ×${entry.quantity}`}`,
  );
  const hasAddonDetails =
    addon && (names.length > 0 || individualName !== null || instances.all.length > 0);
  // A list fallback must not hide the add-on's newly verified specifications or instances.
  const planOrSeatName =
    (!refund && !hasAddonDetails && !(hasIncompleteSeatSpecifications(originalSpec) && names.length)
      ? order.planOrSeatName
      : null) ??
    (names.length
      ? names.join(', ')
      : (individualName ??
        (addon && order.subscriptionName
          ? `${order.subscriptionName}${instances.all.length ? ` ×${instances.all.length}` : ''}`
          : null)));
  const cycle = text(valueOf(features(raw).TOKEN_PLAN_PRICE_CYCLE));
  const billingTerm =
    order.billingTerm ??
    (basePlan && !addon && ['BUY', 'RENEW'].includes(order.orderType)
      ? (({ MONTH: 'monthly', QUARTER: 'quarterly', YEAR: 'yearly' } as const)[
          cycle as 'MONTH' | 'QUARTER' | 'YEAR'
        ] ?? null)
      : null);
  const hidden = order.priceHidden === true || priceIsHidden(raw);
  const fields = hidden
    ? { listPrice: null, discountAmount: null, couponAmount: null, payableAmount: null }
    : {};
  let detail: OrderDetail | undefined;
  if (showDetail) {
    const detailFields = commercialFields(
      { ...raw, NeedHidePriceAndButton: hidden },
      diagnostics,
      api,
      true,
    );
    // Each supplemental amount keeps its own source currency, even when it is unknown.
    const selectAmount = (
      listValue: string | null | undefined,
      listCurrency: string | null | undefined,
      detailValue: string | null | undefined,
      detailCurrency: string | null | undefined,
    ) => {
      const fromList = listValue != null && listValue !== '';
      return {
        value: hidden ? null : fromList ? listValue : (detailValue ?? null),
        currency: (fromList ? listCurrency : detailCurrency) ?? null,
      };
    };
    const listPrice = selectAmount(
      order.listPrice,
      order.listPriceCurrency === undefined ? order.paymentCurrency : order.listPriceCurrency,
      detailFields.listPrice,
      detailFields.listPriceCurrency === undefined
        ? detailFields.paymentCurrency
        : detailFields.listPriceCurrency,
    );
    const discount = selectAmount(
      order.discountAmount,
      order.paymentCurrency,
      detailFields.discountAmount,
      detailFields.paymentCurrency,
    );
    const coupon = selectAmount(
      order.couponAmount,
      order.paymentCurrency,
      detailFields.couponAmount,
      detailFields.paymentCurrency,
    );
    const amount = (value: unknown) => (hidden ? '****' : (strictAmount(value) ?? ''));
    detail = {
      orderId: order.orderId,
      orderType: text(raw.OrderType) ?? order.orderType,
      orderTime: text(raw.OrderTime ?? raw.GmtCreate) ?? order.orderTime,
      amount: hidden ? '****' : (order.payableAmount ?? ''),
      status: text(raw.Status ?? raw.OrderStatus) ?? order.status,
      items: Array.isArray(raw.Items)
        ? raw.Items.map((item) => {
            const record = queryRecord(item) ?? {};
            return {
              name: text(record.Name) ?? '',
              quantity: quantity(record.Quantity) ?? 0,
              amount: amount(record.Amount),
            };
          })
        : [],
      invoiceUrl: text(raw.InvoiceUrl),
      instanceIds: instances.all.length ? instances.all : null,
      seatEntries: seats.length ? seats : null,
      listPrice: listPrice.value,
      listPriceCurrency: listPrice.currency,
      discountAmount: discount.value,
      discountAmountCurrency: discount.currency,
      couponAmount: coupon.value,
      couponAmountCurrency: coupon.currency,
      payableAmount: hidden ? null : (order.payableAmount ?? null),
      priceHidden: hidden,
    };
  }
  return {
    ...order,
    ...fields,
    ...(hidden ? { amount: '****', priceHidden: true } : {}),
    planOrSeatName,
    billingTerm,
    ...(detail ? { detail, detailError: null } : {}),
  };
}

/** New order queries share identity, details and the deadline only within one command. */
export async function querySubscriptionOrders(
  api: ApiClient,
  options: ListOrdersOptions,
  sharedContext?: BillingQueryContext,
): Promise<SubscriptionOrders> {
  if (options.detail && !options.orderId?.trim())
    throw new CliError({
      code: 'INVALID_ARGUMENT',
      message: '--detail requires --order-id.',
      exitCode: 4,
    });
  if (options.type === 'refund' && options.paymentStatus === 'paid')
    throw new CliError({
      code: 'INVALID_ARGUMENT',
      message: '--type refund cannot be combined with --payment-status paid.',
      exitCode: 4,
    });
  const ctx = sharedContext ?? new BillingQueryContext(options.signal);
  let session = sessions.get(ctx);
  if (!session) {
    session = { identity: loadBillingNbid(api, ctx), details: new Map(), detailRequests: 0 };
    sessions.set(ctx, session);
  }
  try {
    const nbid = await session.identity;
    const params: RecordValue = {
      CurrentPage: options.page,
      PageSize: options.pageSize,
      Nbid: nbid,
    };
    if (options.from) params.startDate = Date.parse(`${options.from}T00:00:00.000+08:00`);
    if (options.to) params.endDate = Date.parse(`${options.to}T23:59:59.999+08:00`);
    if (options.type)
      params.OrderType =
        { purchase: 'BUY', renew: 'RENEW', upgrade: 'UPGRADE', refund: 'REFUND' }[options.type] ??
        options.type;
    if (options.paymentStatus) params.OrderStatus = options.paymentStatus.toUpperCase();
    if (options.orderId) params.OrderId = options.orderId;
    if (options.commodityCodeList) params.CommodityCodeList = options.commodityCodeList;
    const raw = assertBusiness(
      await ctx.run((signal) =>
        api.callFlatApi<unknown>({
          product: 'BssOpenAPI-V3',
          action: 'QueryOrderList',
          params,
          signal,
        }),
      ),
      'QueryOrderList',
    );
    // Exact-ID misses return a successful empty array without TotalCount.
    const totalCount =
      options.orderId?.trim() &&
      raw.Success === true &&
      Array.isArray(raw.Data) &&
      raw.Data.length === 0 &&
      !Object.hasOwn(raw, 'TotalCount')
        ? 0
        : raw.TotalCount;
    if (!Array.isArray(raw.Data) || !Number.isSafeInteger(totalCount) || Number(totalCount) < 0)
      throw protocolError('Order list data or total count could not be verified.');
    if (
      (raw.CurrentPage !== undefined && raw.CurrentPage !== options.page) ||
      (raw.PageSize !== undefined && raw.PageSize !== options.pageSize)
    )
      throw protocolError('The returned order pagination does not match the requested page.');
    ctx.consumeRecords(raw.Data.length);
    const diagnostics: SubscriptionDiagnostic[] = [];
    const rows = raw.Data.map((item) => {
      const record = queryRecord(item);
      if (!record) throw protocolError('An order list entry could not be verified.');
      return record;
    });
    if (rows.length > options.pageSize || rows.length > Number(totalCount))
      throw protocolError('The order page count could not be verified.');
    const requestedCommodities = options.commodityCodeList?.split(',');
    for (const row of rows) {
      if (requestedCommodities && !requestedCommodities.includes(text(row.CommodityCode) ?? ''))
        throw protocolError(
          'The returned subscription category does not match the requested filter.',
        );
      if (
        options.paymentStatus &&
        text(row.OrderStatus ?? row.Status)?.toUpperCase() !== options.paymentStatus.toUpperCase()
      )
        throw protocolError('The returned payment status does not match the requested filter.');
      if (options.paymentStatus === 'paid' && text(row.OrderType) === 'REFUND')
        throw protocolError('The paid order filter returned a refund order.');
      if (options.type && text(row.OrderType) !== params.OrderType)
        throw protocolError('The returned order type does not match the requested filter.');
      if (options.from || options.to) {
        const created = isoTime(row.GmtCreate);
        const timestamp = created ? Date.parse(created) : NaN;
        if (
          !Number.isFinite(timestamp) ||
          (typeof params.startDate === 'number' && timestamp < params.startDate) ||
          (typeof params.endDate === 'number' && timestamp > params.endDate)
        )
          throw protocolError('The returned creation date does not match the requested filter.');
      }
    }
    if (options.orderId && rows.some((row) => identifier(row.OrderId) !== options.orderId))
      throw protocolError('The returned order does not match the requested exact order ID.');
    const orders = rows.map((row) => parseOrder(row, diagnostics));
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < orders.length) {
        ctx.throwIfStopped();
        const index = cursor++;
        const order = orders[index];
        const row = rows[index];
        const { addon, basePlan } = classifyCommodity(row);
        const refund = order.orderType === 'REFUND';
        // Ordinary lists also need the detail's specifications and price cycle.
        const needsDetail =
          options.detail ||
          options.expandDetail ||
          refund ||
          ((!order.planOrSeatName ||
            (basePlan && hasIncompleteSeatSpecifications(specifications(row))) ||
            (basePlan && ['BUY', 'RENEW'].includes(order.orderType) && !order.billingTerm)) &&
            (['BUY', 'RENEW', 'UPGRADE'].includes(order.orderType) || addon));
        if (!needsDetail) continue;
        const action = refund ? 'QueryRefundOrderDetail' : 'QueryOrderDetail';
        try {
          const uid = identifier(row.Uid);
          if (refund && !uid) throw protocolError('Refund order identity is unavailable.');
          const key = `${nbid}:${action}:${order.orderId}:${uid ?? ''}`;
          let request = session!.details.get(key);
          if (!request) {
            if (session!.detailRequests >= 100)
              throw protocolError('Order detail request budget reached.');
            session!.detailRequests += 1;
            request = ctx
              .run((signal) =>
                api.callFlatApi<unknown>({
                  product: 'BssOpenAPI-V3',
                  action,
                  params: refund
                    ? { orderId: order.orderId, uid, Nbid: nbid }
                    : { OrderId: order.orderId, Nbid: nbid },
                  signal,
                }),
              )
              .then((response) => {
                const outer = assertBusiness(response, action);
                const detail = refund ? outer : queryRecord(outer.Data);
                if (!detail || identifier(detail.OrderId) !== order.orderId)
                  throw protocolError('Order detail identity could not be verified.');
                return detail;
              });
            session!.details.set(key, request);
          }
          orders[index] = enrichDetail(
            order,
            await request,
            refund,
            addon,
            basePlan,
            options.detail === true || options.expandDetail === true,
            diagnostics,
            specifications(row),
            action,
          );
        } catch (error) {
          ctx.throwIfStopped();
          const safe = safeQueryDiagnostic(action, error);
          diagnostics.push(safe);
          orders[index] = {
            ...order,
            ...(options.detail || options.expandDetail ? { detailError: safe.errorMessage } : {}),
          };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, orders.length) }, worker));
    ctx.throwIfStopped();
    const total = Number(totalCount);
    return {
      orders,
      pagination: {
        page: options.page,
        pageSize: options.pageSize,
        total,
        totalCount: total,
        hasMore: options.page * options.pageSize < total,
      },
      ...(diagnostics.length ? { diagnostics } : {}),
    };
  } catch (error) {
    if (error instanceof CliError) throw error;
    if (error instanceof GatewayBusinessError && error.code === 'InvalidOrderId')
      throw invalidOrderId();
    const safe = safeQueryDiagnostic('QueryOrderList', error);
    throw new CliError({
      code: safe.errorCode,
      message: safe.errorMessage,
      exitCode: safe.errorCode === 'AUTH_REQUIRED' ? 2 : safe.errorCode === 'NETWORK_ERROR' ? 3 : 1,
    });
  } finally {
    if (!sharedContext) ctx.close();
  }
}
