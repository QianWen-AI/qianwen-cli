import { GatewayShapeError } from '../request-adapter.js';
import { site } from '../../site.js';
import { hasConsistentCreditUnits } from '../../utils/tokenplan-credit-units.js';
import { API_ACTION_QUERY_SUBSCRIPTION_PACKS } from '../../types/api-routes.js';
import type { AddonStatus, ParsedAddonPage, TokenPlanAddon } from '../../types/tokenplan-addons.js';
import {
  addonCredits,
  addonFieldDiagnostic,
  addonFingerprint,
  addonId,
  addonInteger,
  addonRecord,
  addonTimestamp,
  assertAddonCommodity,
} from './addons-shared.js';

export const TEAM_ADDON_STATES = {
  active: ['CREATING', 'NORMAL', 'LIMIT'],
  expired: ['RELEASE', 'STOP'],
  refunded: ['REFUNDED'],
} as const;

export const ACTIVE_TEAM_ADDON_STATES = ['NORMAL', 'LIMIT'] as const;

export function parseTeamAddons(value: unknown): ParsedAddonPage {
  const envelope = addonRecord(value);
  if (envelope.Success !== true)
    throw new GatewayShapeError('Team add-on query did not confirm success');
  const data = addonRecord(envelope.Data);
  for (const entity of [envelope, data])
    assertAddonCommodity(entity, site.features.tokenPlanCommodityCodes.addon);
  if (!Array.isArray(data.Items)) throw new GatewayShapeError('Missing team add-on items');
  const diagnostics: ParsedAddonPage['diagnostics'] = [];
  const items = data.Items.map((raw): TokenPlanAddon => {
    const item = addonRecord(raw);
    assertAddonCommodity(item, site.features.tokenPlanCommodityCodes.addon);
    const rights = Array.isArray(item.EquityList)
      ? item.EquityList.filter((v) => v && typeof v === 'object' && v.EquityType === 'CREDITS')
      : [];
    const right = rights.length === 1 ? addonRecord(rights[0]) : null;
    const unitsValid = hasConsistentCreditUnits(item, right);
    const credits = addonCredits(
      unitsValid ? right?.CycleTotalValue : null,
      unitsValid ? right?.CycleSurplusValue : null,
    );
    let startAt = addonTimestamp(right?.CycleStartTime);
    let endAt = addonTimestamp(right?.CycleEndTime);
    if (startAt && endAt && Number(right?.CycleStartTime) > Number(right?.CycleEndTime))
      startAt = endAt = null;
    const status: AddonStatus =
      (Object.entries(TEAM_ADDON_STATES).find(([, states]) =>
        states.some((state) => state === item.Status),
      )?.[0] as Exclude<AddonStatus, 'unknown'> | undefined) ?? 'unknown';
    const historicalWithoutCredits =
      (status === 'expired' || status === 'refunded') &&
      (item.EquityList == null ||
        (Array.isArray(item.EquityList) && item.EquityList.length === 0)) &&
      unitsValid;
    if (
      status === 'unknown' ||
      (!historicalWithoutCredits &&
        (!startAt || !endAt || credits.totalCredits === null || credits.remainingCredits === null))
    ) {
      diagnostics.push(
        addonFieldDiagnostic(API_ACTION_QUERY_SUBSCRIPTION_PACKS, 'UNVERIFIED_ADDON_FIELDS'),
      );
    }
    return { addonId: addonId(item.InstanceCode), status, startAt, endAt, ...credits };
  });
  const page = addonInteger(data.PageNo, 1);
  const pageSize = addonInteger(data.PageSize, 1);
  const totalCount = addonInteger(data.Total, 0);
  if (pageSize > 100 || items.length > pageSize || items.length > totalCount)
    throw new GatewayShapeError('Invalid team add-on count');
  return {
    items,
    fingerprints: data.Items.map(addonFingerprint),
    teamSortKeys: data.Items.map((raw) => {
      const item = addonRecord(raw);
      return {
        purchaseAt: addonTimestamp(item.StartTime),
        status: typeof item.Status === 'string' ? item.Status : null,
      };
    }),
    page,
    pageSize,
    totalCount,
    diagnostics,
  };
}
