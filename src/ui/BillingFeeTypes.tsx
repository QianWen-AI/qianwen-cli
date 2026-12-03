import React from 'react';
import { CommercialOutput } from './CommercialDisplay.js';
import { billingFilterSpec } from './billingCommercial.js';
import { renderWithInk } from './render.js';
import type { BillingFeeTypesViewModel } from '../view-models/billing/filter-options.js';

export function BillingFeeTypes({ vm }: { vm: BillingFeeTypesViewModel }) {
  return <CommercialOutput spec={billingFilterSpec(vm)} />;
}

export async function renderBillingFeeTypes(vm: BillingFeeTypesViewModel): Promise<void> {
  await renderWithInk(<BillingFeeTypes vm={vm} />);
}
