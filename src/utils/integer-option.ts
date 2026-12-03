import { CliError } from './errors.js';

/** Validate the complete input before converting; only an omitted option uses its default. */
export function integerOption(
  value: unknown,
  flag: string,
  fallback: number,
  maximum: number,
): number {
  if (value === undefined) return fallback;
  const number =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() === value && /^\d+$/.test(value)
        ? Number(value)
        : NaN;
  if (!Number.isSafeInteger(number) || number < 1 || number > maximum)
    throw new CliError({
      code: 'INVALID_ARGUMENT',
      message: `${flag} must be an integer between 1 and ${maximum}.`,
      exitCode: 4,
    });
  return number;
}
