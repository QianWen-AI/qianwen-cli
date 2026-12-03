import React from 'react';
import { CommercialOutput } from './CommercialDisplay.js';
import { billingTotalDueSpec } from './billingCommercial.js';
import { renderWithInk } from './render.js';
import type { BillingTotalDueViewModel } from '../view-models/billing/total-due.js';

export function BillingTotalDueInk({ vm }: { vm: BillingTotalDueViewModel }) {
  return <CommercialOutput spec={billingTotalDueSpec(vm)} />;
}

export async function renderBillingTotalDueInk(
  vm: BillingTotalDueViewModel,
  navigation?: { signal: AbortSignal; onInterrupt: () => void },
): Promise<void> {
  navigation?.signal.throwIfAborted();
  await renderWithInk(<BillingTotalDueInk vm={vm} />);
  navigation?.signal.throwIfAborted();
}
