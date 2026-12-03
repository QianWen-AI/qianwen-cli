import React from 'react';
import { CommercialOutput } from './CommercialDisplay.js';
import { billingOverviewSpec } from './billingCommercial.js';
import { renderWithInk } from './render.js';
import type { BillingOverviewViewModel } from '../view-models/billing/overview.js';
import { renderCollectedTable } from './paginated-table.js';

export function BillingOverviewInk({ vm }: { vm: BillingOverviewViewModel }) {
  return <CommercialOutput spec={billingOverviewSpec(vm)} />;
}

export async function renderBillingOverviewInk(
  vm: BillingOverviewViewModel,
  navigation?: { signal: AbortSignal; onInterrupt: () => void },
): Promise<void> {
  const spec = billingOverviewSpec(vm);
  if (
    await renderCollectedTable(
      spec.title!,
      spec.headers,
      spec.rows,
      [spec.metadata!.join('    ')],
      [],
      navigation,
      { minWidths: [...spec.minWidths], notes: spec.notes, compactFooter: true },
    )
  )
    return;
  await renderWithInk(<BillingOverviewInk vm={vm} />);
}
