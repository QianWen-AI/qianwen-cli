import type { BillingFilterOptions, BillingFilterSelector } from '../../types/billing-payg.js';
import { BILLING_PAYG_SERVICE_LABELS } from '../../types/billing-payg.js';

export function buildBillingFeeTypesViewModel(data: BillingFilterOptions) {
  return {
    title: 'FEE TYPES',
    headers: ['Code', 'Name'],
    rows: data.items.map((item) => [item.code, item.name]),
    emptyMessage: 'No fee types were found in your account history.',
    notes: ['Use the Code value with --fee-type'],
  };
}

export type BillingFeeTypesViewModel = ReturnType<typeof buildBillingFeeTypesViewModel>;

export function buildBillingFilterValuesViewModel(
  data: BillingFilterOptions,
  dimension: BillingFilterSelector,
): BillingFeeTypesViewModel {
  if (dimension === 'fee-type') return buildBillingFeeTypesViewModel(data);
  const presentation = {
    service: { title: 'SERVICE FILTER VALUES', flag: '--service' },
    model: { title: 'BASE MODEL FILTER VALUES', flag: '--model' },
    'api-key': { title: 'API KEY FILTER VALUES', flag: '--api-key-id' },
    'production-step': { title: 'PRODUCTION STEP FILTER VALUES', flag: '--production-step' },
  }[dimension];
  return {
    ...buildBillingFeeTypesViewModel(data),
    title: presentation.title,
    headers: dimension === 'api-key' ? ['Key ID', 'Description'] : ['Code', 'Name'],
    rows: data.items.map((item) => [
      item.code,
      dimension === 'service'
        ? (BILLING_PAYG_SERVICE_LABELS.get(item.code) ?? item.name)
        : dimension === 'api-key'
          ? (item.description ?? '—')
          : item.name,
    ]),
    emptyMessage: 'No filter values were found in your account history.',
    notes: [
      `Use the ${dimension === 'api-key' ? 'Key ID' : 'Code'} value with ${presentation.flag}`,
    ],
  };
}
