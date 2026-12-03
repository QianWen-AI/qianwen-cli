import type { SubscriptionDiagnostic } from './subscription.js';
import type { ExitCode } from '../utils/exit-codes.js';

export type AddonEdition = 'individual' | 'team';
export type AddonStatus = 'active' | 'expired' | 'refunded' | 'unknown';
export interface TokenPlanAddon {
  addonId: string;
  status: AddonStatus;
  startAt: string | null;
  endAt: string | null;
  totalCredits: string | null;
  remainingCredits: string | null;
  remainingPct: number | null;
}
export interface AddonParent {
  subscriptionId: string | null;
  commodityCode: string;
  edition: AddonEdition;
  tier: string | null;
  status: 'active';
  endAt: string | null;
}
export interface AddonDiagnostic extends SubscriptionDiagnostic {
  scope: 'parent' | 'items';
}
export interface ParsedAddonPage {
  items: TokenPlanAddon[];
  fingerprints: string[];
  /** Internal purchase ordering; never projected into add-on JSON fields. */
  teamSortKeys?: Array<{ purchaseAt: string | null; status: string | null }>;
  page: number;
  pageSize: number;
  totalCount: number;
  diagnostics: AddonDiagnostic[];
}
export interface TokenPlanAddonsOptions {
  edition: AddonEdition;
  addonId?: string;
  status?: 'all' | Exclude<AddonStatus, 'unknown'>;
  page?: number;
  pageSize?: number;
  signal?: AbortSignal;
}
export interface TokenPlanAddonsResult {
  parent: AddonParent | null;
  items: TokenPlanAddon[] | null;
  pagination: {
    page: number;
    pageSize: number;
    totalCount: number | null;
    hasMore: boolean | null;
  };
  completeness: 'complete' | 'partial' | 'unknown';
  diagnostics: AddonDiagnostic[];
  exitCode: ExitCode;
}
