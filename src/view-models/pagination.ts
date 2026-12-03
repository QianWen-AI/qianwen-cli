export interface PaginationSummary {
  page: number;
  pageSize: number;
  itemCount: number;
  totalCount: number | null;
  hasMore?: boolean | null;
}

/** Static output is safe only when the entire verified collection is on the first page. */
export function isCompleteSinglePage(value: PaginationSummary): boolean {
  return (
    value.page === 1 &&
    value.pageSize > 0 &&
    value.totalCount !== null &&
    Number.isSafeInteger(value.totalCount) &&
    value.totalCount >= 0 &&
    value.totalCount <= value.pageSize &&
    value.itemCount === value.totalCount &&
    value.hasMore !== true &&
    value.hasMore !== null
  );
}

/** Describe the committed data page, independently of its terminal viewport. */
export function formatPaginationSummary(value: PaginationSummary): string {
  const { page, pageSize, itemCount, totalCount } = value;
  const pages = totalCount === null ? 'unknown' : Math.max(1, Math.ceil(totalCount / pageSize));
  const hasMore =
    value.hasMore === undefined
      ? totalCount === null
        ? null
        : page * pageSize < totalCount
      : value.hasMore;
  return `Page ${page}/${pages} | Page size ${pageSize} | Showing ${itemCount} of ${totalCount ?? 'unknown'} | Has more: ${hasMore === null ? 'unknown' : hasMore ? 'yes' : 'no'}`;
}
