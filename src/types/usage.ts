import type { TokenPlanEditionStatus } from './tokenplan-subscription.js';
import type { SubscriptionDiagnostic } from './subscription.js';

// Usage summary response
export interface UsageSummaryResponse {
  period: { from: string; to: string };
  free_tier: FreeTierUsage[];
  token_plan: TokenPlan;
  pay_as_you_go: PayAsYouGo;
}

export interface FreeTierUsage {
  model_id: string;
  quota: {
    remaining: number;
    total: number;
    unit: string;
    used_pct: number;
    status?: 'valid' | 'exhaust' | 'expire';
    resetDate: string | null;
  } | null;
}

export interface TokenPlan {
  subscribed: boolean | null;
  individual?: TokenPlanEditionStatus;
  team?: TokenPlanEditionStatus;
  diagnostics?: SubscriptionDiagnostic[];
  planName?: string; // e.g. "Token Plan 团队版（月）"
  status?: 'valid' | 'exhaust' | 'invalid';
  totalCredits?: number; // InitCapacityBaseValue
  remainingCredits?: number; // CurrCapacityBaseValue (or periodMonthlyShift)
  usedPct?: number; // computed: (total - remaining) / total * 100
  resetDate?: string; // ISO date: NextCycleFlushTime (seat summary) or EndTime (legacy)
  addonRemaining?: number; // sum of all addon CurrCapacityBaseValue
}

export interface PayAsYouGo {
  models: PayAsYouGoModel[];
  total: { cost: number; currency: string };
  services?: PayAsYouGoService[];
  line_item_total?: { cost: number; currency: string };
  total_source?: 'settlement' | 'line_items';
  collectionCompleteness?: 'complete';
}

export interface PayAsYouGoService {
  service_id: string;
  service_name: string;
  usage: Record<string, number>;
  cost: number;
  currency: string;
}

export interface PayAsYouGoModel {
  model_id: string;
  usage: Record<string, number>; // tokens_in, tokens_out, images, characters, seconds
  cost: number;
  currency: string;
}

// Usage breakdown response
export interface UsageBreakdownResponse {
  model_id: string;
  billing?: string; // billing source identifier
  period: { from: string; to: string };
  granularity: 'day' | 'month' | 'quarter';
  rows: UsageBreakdownRow[];
  total: UsageBreakdownTotal;
}

export interface UsageBreakdownUsage {
  tokens_in?: number;
  tokens_out?: number;
  images?: number;
  characters?: number;
  seconds?: number;
  voices?: number;
  // Index signature: allow dynamic billing units extracted from
  // unknown "Per X Y" formats (e.g. "calls", "request") to pass through.
  [key: string]: number | undefined;
}

export interface UsageBreakdownRow {
  period: string;
  tokens_in?: number;
  tokens_out?: number;
  usage?: UsageBreakdownUsage;
  cost?: number;
  currency?: string;
}

export interface UsageBreakdownTotal {
  tokens_in?: number;
  tokens_out?: number;
  usage?: UsageBreakdownUsage;
  cost?: number;
  currency?: string;
}

// Usage logs response
export interface UsageEntry {
  key: string;
  value: number;
}

export interface UsageLogItem {
  requestId: string;
  model: string;
  createdAt: string;
  statusCode: number;
  durationMs: number;
  firstOutputDurationMs: number;
  errorCode: string | null;
  usages: UsageEntry[];
}

export interface UsageLogsResponse {
  totalCount: number;
  page: number;
  pageSize: number;
  period: { from: string; to: string };
  items: UsageLogItem[];
}
