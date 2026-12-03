import type { TokenPlanSeatDetailsViewModel } from '../../types/tokenplan-subscription.js';
import { formatResponsiveTextTable } from '../format.js';

export function formatTokenPlanSeatDetails(
  details: TokenPlanSeatDetailsViewModel,
  width = Infinity,
): string {
  const body = formatResponsiveTextTable(details.headers, details.rows, width, 0);
  const rows = details.rows.length ? [body] : [];
  return (details.noteAfterRows ? [...rows, details.note] : [details.note, ...rows])
    .filter(Boolean)
    .join('\n');
}
