/** A unique Credits marker supplies the default unit; explicit units must agree. */
export function hasConsistentCreditUnits(
  ...sources: Array<Record<string, unknown> | null | undefined>
): boolean {
  return sources.every((source) =>
    ['Unit', 'UnitName', 'EquityUnit'].every((key) => {
      const unit = source?.[key];
      return (
        unit == null || (typeof unit === 'string' && /^(?:credit|credits)$/i.test(unit.trim()))
      );
    }),
  );
}
