import { stripVTControlCharacters } from 'node:util';
import type { AddonEdition, TokenPlanAddonsResult } from '../../types/tokenplan-addons.js';
import { formatAsiaShanghaiDate, SHANGHAI_TIME_NOTE } from '../../utils/date.js';
import { TOKENPLAN_SOLO_ADDON_COMMODITY } from '../../types/api-routes.js';
import { site } from '../../site.js';
import { formatPaginationSummary } from '../pagination.js';

const text = (value: string) =>
  Array.from(stripVTControlCharacters(value))
    .filter((c) => {
      const code = c.charCodeAt(0);
      return code >= 32 && (code < 127 || code > 159);
    })
    .join('');
const date = (value: string | null) => (value ? formatAsiaShanghaiDate(value, 'datetime') : '—');

export function buildTokenPlanAddonsViewModel(
  result: TokenPlanAddonsResult,
  edition: AddonEdition,
) {
  const { parent, items, pagination, completeness, diagnostics } = result;
  const data = { parent, items, pagination, completeness, diagnostics };
  const parentFailed = diagnostics.some((entry) => entry.scope === 'parent');
  const parentLines = parent
    ? [
        ...(parent.subscriptionId
          ? [`Parent Subscription ID: ${text(parent.subscriptionId)}`]
          : []),
        ...(parent.commodityCode ? [`Commodity: ${text(parent.commodityCode)}`] : []),
        `Edition: ${edition}`,
        ...(parent.tier != null ? [`Tier: ${parent.tier}`] : []),
        `Status: ${parent.status}`,
        `End At: ${date(parent.endAt)}`,
      ]
    : [
        `Edition: ${edition}`,
        `Status: ${parentFailed ? 'unknown' : 'not_subscribed'}`,
        'End At: —',
      ];
  if (!parent && items?.length)
    parentLines.push('Parent unavailable; add-on records are shown below.');
  const columns = [
    'Add-on ID',
    'Status',
    'Start At',
    'End At',
    'Total Credits',
    'Remaining Credits',
    'Remaining (%)',
  ];
  const rows = (items ?? []).map((item) => [
    text(item.addonId),
    item.status,
    date(item.startAt),
    date(item.endAt),
    item.totalCredits ?? '—',
    item.remainingCredits ?? '—',
    item.remainingPct === null ? '—' : `${Math.round(item.remainingPct * 100) / 100}%`,
  ]);
  const prefix = `${edition === 'individual' ? TOKENPLAN_SOLO_ADDON_COMMODITY : site.features.tokenPlanCommodityCodes.addon}-`;
  const tableIdPrefix =
    items?.length &&
    items.every(
      (item) => item.addonId.startsWith(prefix) && text(item.addonId).length > prefix.length,
    )
      ? prefix
      : null;
  const tableRows = tableIdPrefix
    ? rows.map(([id, ...cells]) => [id!.slice(tableIdPrefix.length), ...cells])
    : rows;
  const notes = [
    SHANGHAI_TIME_NOTE,
    ...(edition === 'team'
      ? items?.length
        ? [
            'Add-on Start At / End At: console CREDITS interval; parent End At: subscription expiry.',
          ]
        : []
      : ['Scope: ACTIVE add-ons only, including zero remaining Credits.']),
    ...(parentFailed ? ['Parent subscription details could not be fully verified.'] : []),
    ...(diagnostics.length
      ? [`Note: ${diagnostics.length} diagnostic(s), see --format json for details`]
      : []),
  ];
  return {
    data,
    parentLines,
    columns,
    rows,
    tableRows,
    tableIdPrefix,
    notes,
    empty:
      pagination.totalCount === null
        ? 'Add-on records unavailable; the query did not complete.'
        : 'No matching add-ons.',
    footer:
      pagination.totalCount === 0
        ? null
        : formatPaginationSummary({ ...pagination, itemCount: items?.length ?? 0 }),
  };
}
export type TokenPlanAddonsViewModel = ReturnType<typeof buildTokenPlanAddonsViewModel>;
