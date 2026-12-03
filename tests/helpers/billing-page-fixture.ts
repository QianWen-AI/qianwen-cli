import { makeMockApiClient } from './service-mocks.js';

const snapshot = Symbol('billing fixture rows');

/** Marks complete fixture rows so the mock API can serve real addressed daily pages. */
export function billingRowsFixture(rows: unknown[]): Record<string, unknown> {
  return {
    Data: rows,
    TotalCount: rows.length,
    MaxResults: 100,
    NextBatchToken: '',
    [snapshot]: rows,
  };
}

export function makeBillingMockApiClient(overrides?: Parameters<typeof makeMockApiClient>[0]) {
  const flat = overrides?.flat;
  return makeMockApiClient({
    ...overrides,
    ...(flat
      ? {
          flat: async (request) => {
            const response = await flat(request);
            if (
              request.action !== 'MaasListConsumeSummary' ||
              request.params?.Granularity !== 'DAILY' ||
              !response ||
              typeof response !== 'object' ||
              !(snapshot in response)
            )
              return response;
            const rows = (response as { [snapshot]: unknown[] })[snapshot];
            const size = Number(request.params.MaxResults);
            const current = Number(request.params.CurrentPage);
            const offset = (current - 1) * size;
            const batchOffset = Math.floor((current - 1) / 5) * 5 * size;
            return {
              Data: rows.slice(offset, offset + size),
              TotalCount: rows.length,
              MaxResults: size,
              NextBatchToken: '',
              PrimaryKeys:
                request.params.PrimaryKeys ??
                rows
                  .slice(batchOffset, batchOffset + 5 * size)
                  .map((_, index) => `opaque/中文+${batchOffset + index}=%`),
            };
          },
        }
      : {}),
  });
}
