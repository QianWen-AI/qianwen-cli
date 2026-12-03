import type {
  AnalysisGranularity,
  BreakdownGroupBy,
  ChargeType,
} from '../../types/billing-extra.js';
import { CliError } from '../../utils/errors.js';

const VALID_GROUP_BY: BreakdownGroupBy[] = ['model', 'api-key'];
const CHARGE_TYPE_MAP: Record<string, ChargeType> = {
  subscription: 'prepaid',
  payg: 'postpaid',
  all: 'all',
};
const VALID_GRANULARITY: AnalysisGranularity[] = ['day', 'month'];

export function parseGroupBy(raw: unknown, fallback: BreakdownGroupBy = 'model'): BreakdownGroupBy {
  if (raw === undefined) return fallback;
  if (typeof raw === 'string' && (VALID_GROUP_BY as string[]).includes(raw)) {
    return raw as BreakdownGroupBy;
  }
  throw new CliError({
    code: 'INVALID_ARGUMENT',
    message: '--group-by must be model or api-key.',
    exitCode: 4,
  });
}

export function parseChargeType(raw: unknown, fallback: ChargeType = 'all'): ChargeType {
  if (raw === undefined) return fallback;
  if (typeof raw === 'string' && Object.hasOwn(CHARGE_TYPE_MAP, raw)) {
    return CHARGE_TYPE_MAP[raw];
  }
  throw new CliError({
    code: 'INVALID_ARGUMENT',
    message: '--charge-type must be all, subscription or payg.',
    exitCode: 4,
  });
}

export function parseGranularity(
  raw: unknown,
  fallback: AnalysisGranularity = 'day',
): AnalysisGranularity {
  if (raw === undefined) return fallback;
  if (typeof raw === 'string' && (VALID_GRANULARITY as string[]).includes(raw)) {
    return raw as AnalysisGranularity;
  }
  throw new CliError({
    code: 'INVALID_ARGUMENT',
    message: '--granularity must be day or month.',
    exitCode: 4,
  });
}

export function defaultMonthRange(): { from: string; to: string } {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  return { from: `${yyyy}-${mm}-01`, to: formatYMD(now) };
}

export function defaultCurrentMonthCycle(): { from: string; to: string } {
  const now = new Date();
  const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  return { from: ym, to: ym };
}

function formatYMD(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
