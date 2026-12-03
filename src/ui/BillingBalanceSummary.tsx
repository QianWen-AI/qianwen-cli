import React from 'react';
import { CommercialOutput } from './CommercialDisplay.js';
import { billingBalanceSpec } from './billingCommercial.js';
import { renderWithInk } from './render.js';
import type { AccountBalanceViewModel } from '../view-models/billing/balance.js';
export interface BillingBalanceSummaryProps {
  vm: AccountBalanceViewModel;
}

export function BillingBalanceSummaryInk({ vm }: { vm: AccountBalanceViewModel }) {
  return <CommercialOutput spec={billingBalanceSpec(vm)} />;
}

export async function renderBalanceSummaryInk(vm: AccountBalanceViewModel): Promise<void> {
  await renderWithInk(<BillingBalanceSummaryInk vm={vm} />);
}
