import { GatewayShapeError } from '../request-adapter.js';
import { DecimalAmount } from '../../utils/decimal-amount.js';
import type { AddonDiagnostic, TokenPlanAddon } from '../../types/tokenplan-addons.js';

export function addonRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new GatewayShapeError('Invalid Token Plan add-on response');
  }
  return value as Record<string, unknown>;
}

export function addonInteger(value: unknown, minimum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new GatewayShapeError('Invalid Token Plan add-on pagination');
  }
  return value;
}

export function addonId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim()) {
    throw new GatewayShapeError('Invalid Token Plan add-on identity');
  }
  return value;
}

export function addonTimestamp(value: unknown): string | null {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= 8_640_000_000_000_000
    ? new Date(value).toISOString()
    : null;
}

export function addonFieldDiagnostic(api: string, errorCode: string): AddonDiagnostic {
  return {
    api,
    scope: 'items',
    errorCode,
    errorMessage: 'Some add-on fields could not be verified.',
  };
}

export function addonCredits(
  total: unknown,
  remaining: unknown,
): Pick<TokenPlanAddon, 'totalCredits' | 'remainingCredits' | 'remainingPct'> {
  const parse = (value: unknown) => {
    try {
      return DecimalAmount.fromApi(value);
    } catch {
      return null;
    }
  };
  const totalValue = parse(total);
  let remainingValue = parse(remaining);
  if (totalValue && remainingValue && remainingValue.compare(totalValue) > 0) remainingValue = null;
  const totalCredits = totalValue?.toCanonicalString() ?? null;
  const remainingCredits = remainingValue?.toCanonicalString() ?? null;
  return {
    totalCredits,
    remainingCredits,
    remainingPct:
      totalCredits !== null && remainingCredits !== null && totalCredits !== '0'
        ? (Number(remainingCredits) / Number(totalCredits)) * 100
        : null,
  };
}

export function addonFingerprint(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(addonFingerprint).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${addonFingerprint(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

export function assertAddonCommodity(entity: Record<string, unknown>, expected: string): void {
  for (const key of ['ProductCode', 'CommodityCode', 'commodityCode']) {
    if (Object.hasOwn(entity, key) && entity[key] !== expected) {
      throw new GatewayShapeError('Token Plan add-on commodity mismatch');
    }
  }
}
