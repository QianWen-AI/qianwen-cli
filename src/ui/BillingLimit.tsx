import React from 'react';
import { CommercialOutput } from './CommercialDisplay.js';
import { billingLimitSpec } from './billingCommercial.js';
import { renderWithInk } from './render.js';
import type { BillingLimitViewModel } from '../view-models/billing/limit.js';
export interface BillingLimitInkProps {
  vm: BillingLimitViewModel;
}

export function BillingLimitInk({ vm }: { vm: BillingLimitViewModel }) {
  return <CommercialOutput spec={billingLimitSpec(vm)} />;
}

export async function renderBillingLimitInk(vm: BillingLimitViewModel): Promise<void> {
  await renderWithInk(<BillingLimitInk vm={vm} />);
}
