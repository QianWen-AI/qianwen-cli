/** Token Plan subscription orchestration. */
import type { ApiClient } from '../api/api-client.js';
import type {
  CheckInstancesRenewableResponse,
  CheckTokenPlanAutoRenewalResponse,
  GetSeatSubscriptionSummaryResponse,
  GetSubscriptionSummaryResponse,
} from '../types/api-models.js';
import type { SubscriptionDiagnostic } from '../types/subscription.js';
import type {
  ListTokenPlanSeatsParams,
  TokenPlanSeatDetails,
  TokenPlanSeatsResult,
  TokenPlanStatusResult,
  TokenPlanStatusOptions,
} from '../types/tokenplan-subscription.js';
import { site } from '../site.js';
import {
  buildTeamRenewable,
  enrichTeamTokenPlan,
  fetchIndividualTokenPlan,
  fetchTeamTokenPlan,
  confirmedTeamAutoRenew,
  teamResponseData,
  subscriptionTimestamp,
  unknownTokenPlanEdition,
  type TeamTokenPlanResult,
} from './tokenplan-service.js';
import type { TokenPlanEditionStatus } from '../types/tokenplan-subscription.js';
import { CliError } from '../utils/errors.js';
import {
  fetchTokenPlanSeatDetails,
  loadTokenPlanSeats,
  resolveTokenPlanSeatAssignments,
} from './tokenplan-seat-details.js';
import { safeSubscriptionDiagnostic } from './subscription-diagnostics.js';
import { createTokenPlanBenefitsReader } from './tokenplan-benefits.js';
import type { TokenPlanHarnessBenefits } from './tokenplan-benefits.js';

const API_PRODUCT_BSS = 'BssOpenAPI-V3';
const API_PRODUCT_BSS_LEGACY = 'BssOpenApi';
const STATUS_SOFT_TIMEOUT_MS = 35_000;
const PRODUCT_LABEL = 'Token Plan Team Edition';

interface SubCallSpec<T> {
  api: string;
  invoke: (signal: AbortSignal) => Promise<T>;
}

interface SubCallResult<T> {
  api: string;
  data: T | null;
  diagnostic: SubscriptionDiagnostic | null;
}

async function runWithSoftTimeout(
  calls: Array<SubCallSpec<unknown>>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Array<SubCallResult<unknown>>> {
  if (signal?.aborted) throw signal.reason;
  const controller = new AbortController();
  let active = true;
  const settled = new Set<number>();
  const results: Array<SubCallResult<unknown>> = calls.map((c) => ({
    api: c.api,
    data: null,
    diagnostic: null,
  }));

  const tasks = calls.map(async (c, idx) => {
    try {
      const data = await c.invoke(controller.signal);
      if (active) results[idx]!.data = data;
    } catch (error) {
      if (active) results[idx]!.diagnostic = safeSubscriptionDiagnostic(c.api, error);
    } finally {
      settled.add(idx);
    }
  });

  let timeoutHandle: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<void>((resolve) => {
    timeoutHandle = setTimeout(() => resolve(), timeoutMs);
  });
  let abortHandler: (() => void) | undefined;
  const abortPromise = new Promise<void>((_resolve, reject) => {
    abortHandler = () => {
      controller.abort(signal?.reason);
      reject(
        signal?.reason ??
          new CliError({ code: 'USER_INTERRUPTED', message: 'Query interrupted.', exitCode: 130 }),
      );
    };
    signal?.addEventListener('abort', abortHandler, { once: true });
    if (signal?.aborted) abortHandler();
  });
  try {
    await Promise.race([Promise.allSettled(tasks), timeoutPromise, abortPromise]);
  } finally {
    active = false;
    controller.abort();
    if (timeoutHandle) clearTimeout(timeoutHandle);
    if (abortHandler) signal?.removeEventListener('abort', abortHandler);
  }

  for (const [index, result] of results.entries()) {
    if (!settled.has(index)) {
      result.diagnostic = {
        api: result.api,
        errorCode: 'Timeout',
        errorMessage: 'The service did not respond in time. Try again later.',
      };
    }
  }
  return results;
}

export class SubscriptionTokenPlanService {
  constructor(private readonly apiClient: ApiClient) {}

  async getTokenPlanStatus(options: TokenPlanStatusOptions = {}): Promise<TokenPlanStatusResult> {
    const edition = options.edition ?? 'all';
    if (!['individual', 'team', 'all'].includes(edition)) {
      throw new CliError({
        code: 'INVALID_ARGUMENT',
        message: 'Invalid Token Plan edition.',
        exitCode: 4,
      });
    }
    if (options.signal?.aborted) throw options.signal.reason;
    const productCode = site.features.tokenPlanCommodityCodes.teams;
    const diagnostics: SubscriptionDiagnostic[] = [];

    let teamPromise: Promise<TeamTokenPlanResult> | undefined;
    const getTeam = (signal: AbortSignal) =>
      (teamPromise ??= fetchTeamTokenPlan(this.apiClient, signal));
    let individualPromise: Promise<TokenPlanEditionStatus> | undefined;
    const getIndividual = (signal: AbortSignal) =>
      (individualPromise ??= fetchIndividualTokenPlan(this.apiClient, signal, { enhanced: true }));

    // Phase 1: run independent summary APIs in parallel.
    const phase1Calls: Array<SubCallSpec<unknown>> = [];
    if (edition !== 'team')
      phase1Calls.push(
        {
          api: 'IndividualSubscription',
          invoke: getIndividual,
        },
        {
          api: 'HarnessAllowances',
          invoke: async (signal) => {
            const individual = await getIndividual(signal);
            if (individual.status !== 'active') return null;
            return createTokenPlanBenefitsReader(this.apiClient, signal).loadHarnessBenefits();
          },
        },
      );
    if (edition !== 'individual')
      phase1Calls.push(
        { api: 'TeamInstances', invoke: getTeam },
        {
          api: 'TeamSeatDetails',
          invoke: (signal) => fetchTokenPlanSeatDetails(this.apiClient, signal),
        },
        {
          api: 'GetSeatSubscriptionSummary',
          invoke: (signal) =>
            this.apiClient.callFlatApi<GetSeatSubscriptionSummaryResponse>({
              product: API_PRODUCT_BSS,
              action: 'GetSeatSubscriptionSummary',
              signal,
              params: { productCode },
            }),
        },
        {
          api: 'GetSubscriptionSummary',
          invoke: (signal) =>
            this.apiClient.callFlatApi<GetSubscriptionSummaryResponse>({
              product: API_PRODUCT_BSS,
              action: 'GetSubscriptionSummary',
              signal,
              params: { productCode },
            }),
        },
        {
          api: 'CheckTokenPlanAutoRenewal',
          invoke: (signal) =>
            this.apiClient.callFlatApi<CheckTokenPlanAutoRenewalResponse>({
              product: API_PRODUCT_BSS_LEGACY,
              action: 'CheckTokenPlanAutoRenewal',
              signal,
              params: { CommodityCode: productCode },
            }),
        },
        {
          api: 'CheckInstancesRenewable',
          invoke: async (signal) => {
            const { instanceId } = await getTeam(signal);
            if (!instanceId) return null;
            return this.apiClient.callFlatApi<CheckInstancesRenewableResponse>({
              product: API_PRODUCT_BSS,
              action: 'CheckInstancesRenewable',
              signal,
              params: {
                'instanceIdentities.1.InstanceId': instanceId,
                'instanceIdentities.1.CommodityCode': productCode,
                'instanceIdentities.1.ResourceType': 'subscription',
              },
            });
          },
        },
      );

    const results = await runWithSoftTimeout(phase1Calls, STATUS_SOFT_TIMEOUT_MS, options.signal);

    const lookup = new Map<string, unknown>();
    for (const r of results) {
      if (r.diagnostic) diagnostics.push(r.diagnostic);
      if (r.data !== null) lookup.set(r.api, r.data);
    }

    return this.assembleTokenPlanStatus(lookup, diagnostics, edition);
  }

  private assembleTokenPlanStatus(
    lookup: Map<string, unknown>,
    diagnostics: SubscriptionDiagnostic[],
    edition: 'individual' | 'team' | 'all',
  ): TokenPlanStatusResult {
    const individual =
      edition === 'team'
        ? undefined
        : ((lookup.get('IndividualSubscription') as TokenPlanEditionStatus | undefined) ??
          unknownTokenPlanEdition('individual'));
    if (individual && lookup.has('HarnessAllowances')) {
      const benefits = lookup.get('HarnessAllowances') as TokenPlanHarnessBenefits;
      individual.harnessAllowances = benefits.allowances;
      individual.harnessHasResourcePack = benefits.hasResourcePack;
    }
    const teamInstances = lookup.get('TeamInstances') as TeamTokenPlanResult | undefined;
    const team =
      edition === 'individual'
        ? undefined
        : enrichTeamTokenPlan(
            teamInstances?.team ?? unknownTokenPlanEdition('team'),
            lookup.get('GetSeatSubscriptionSummary'),
            lookup.get('GetSubscriptionSummary'),
            lookup.get('CheckTokenPlanAutoRenewal'),
          );
    const renewable =
      edition === 'individual'
        ? null
        : buildTeamRenewable(
            lookup.get('CheckInstancesRenewable'),
            teamInstances?.instanceId ?? null,
          );
    if (team) {
      team.seatDetails = resolveTokenPlanSeatAssignments(
        lookup.get('TeamSeatDetails') as TokenPlanSeatDetails | undefined,
        team,
      );
      team.subscriptionId = null;
      // Response diagnostics are already collected by enrichTeamTokenPlan.
      const seatData = teamResponseData(
        lookup.get('GetSeatSubscriptionSummary'),
        'GetSeatSubscriptionSummary',
        [],
      );
      team.confirmedAutoRenew =
        team.status === 'not_subscribed'
          ? null
          : confirmedTeamAutoRenew(lookup.get('CheckTokenPlanAutoRenewal'));
      team.endAt = subscriptionTimestamp(seatData?.EndTime);
    }
    return {
      ...(individual ? { individual } : {}),
      ...(team ? { team } : {}),
      product: team ? PRODUCT_LABEL : 'Token Plan Individual Edition',
      period: team ? team.period : (individual?.period ?? null),
      autoRenew: team ? team.autoRenew : (individual?.autoRenew ?? null),
      renewable,
      seatSummary: team?.seatSummary ?? null,
      diagnostics: [
        ...diagnostics,
        ...(individual?.diagnostics ?? []),
        ...(team?.diagnostics ?? []),
        ...(team?.seatDetails?.diagnostics ?? []),
      ],
    };
  }

  // Both list and status share the ModelStudio seat parser and query budgets.
  async listTokenPlanSeats(params: ListTokenPlanSeatsParams = {}): Promise<TokenPlanSeatsResult> {
    return loadTokenPlanSeats(this.apiClient, params);
  }
}
