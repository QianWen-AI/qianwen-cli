import type { ApiClient } from '../api/api-client.js';
import { classifyHttpError } from '../utils/api-errors.js';
import { CliError } from '../utils/errors.js';
import { loginCommand } from '../utils/runtime-mode.js';
import type { BillingQueryDiagnostic } from '../types/billing-query.js';
export type { BillingQueryDiagnostic } from '../types/billing-query.js';

export function protocolError(message: string): CliError {
  return new CliError({ code: 'PROTOCOL_ERROR', message, exitCode: 1 });
}

export function queryRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function strictCurrency(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Z]{3}$/.test(value.trim()) ? value.trim() : null;
}

/** Validate before using the existing twelve-decimal arithmetic, without rounding tiny values. */
export function strictAmount(value: unknown): string | null {
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  let text = String(value).trim();
  if (typeof value === 'number' && /e/i.test(text)) {
    const match = /^(-?)(\d+)(?:\.(\d+))?e([+-]?\d+)$/i.exec(text);
    if (!match) return null;
    const digits = match[2] + (match[3] ?? '');
    const point = match[2].length + Number(match[4]);
    text =
      match[1] +
      (point <= 0
        ? `0.${'0'.repeat(-point)}${digits}`
        : point >= digits.length
          ? digits + '0'.repeat(point - digits.length)
          : `${digits.slice(0, point)}.${digits.slice(point)}`);
  }
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) return null;
  const negative = text.startsWith('-');
  const [integer, fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const trimmedFraction = fraction.replace(/0+$/, '');
  if (trimmedFraction.length > 12) return null;
  const whole = integer.replace(/^0+(?=\d)/, '');
  if (whole === '0' && !trimmedFraction) return '0.00';
  return `${negative ? '-' : ''}${whole}.${trimmedFraction.padEnd(2, '0')}`;
}

/** Exact signed arithmetic for the new queries, including decimals above Number's range. */
export function sumQueryAmounts(values: string[]): string {
  let total = 0n;
  const factor = 10n ** 12n;
  for (const value of values) {
    const validated = strictAmount(value);
    if (validated === null)
      throw protocolError('An amount cannot be summed at the supported precision.');
    const negative = validated.startsWith('-');
    const [whole, fraction = ''] = (negative ? validated.slice(1) : validated).split('.');
    const units = BigInt(whole) * factor + BigInt(fraction.padEnd(12, '0'));
    total += negative ? -units : units;
  }
  const negative = total < 0n;
  const digits = (negative ? -total : total).toString().padStart(13, '0');
  return strictAmount(`${negative ? '-' : ''}${digits.slice(0, -12)}.${digits.slice(-12)}`)!;
}

export function subtractQueryAmounts(left: string, right: string): string {
  return sumQueryAmounts([left, right.startsWith('-') ? right.slice(1) : `-${right}`]);
}

export function safeQueryDiagnostic(api: string, error: unknown): BillingQueryDiagnostic {
  const classified = classifyHttpError(error);
  const protocol =
    error instanceof SyntaxError ||
    (error instanceof Error && ['ResponseParseError', 'GatewayShapeError'].includes(error.name)) ||
    classified.code === 'PROTOCOL_ERROR';
  const errorCode = protocol
    ? 'PROTOCOL_ERROR'
    : classified.exitCode === 2
      ? 'AUTH_REQUIRED'
      : classified.exitCode === 3
        ? 'NETWORK_ERROR'
        : classified.exitCode === 130
          ? 'INTERRUPTED'
          : 'SERVICE_UNAVAILABLE';
  const errorMessage =
    errorCode === 'AUTH_REQUIRED'
      ? `Billing identity could not be verified. Run: ${loginCommand()}`
      : errorCode === 'NETWORK_ERROR'
        ? 'The billing service could not be reached.'
        : errorCode === 'PROTOCOL_ERROR'
          ? 'The billing response could not be verified.'
          : errorCode === 'INTERRUPTED'
            ? 'The billing query was cancelled.'
            : 'The billing service is temporarily unavailable.';
  return { api, errorCode, errorMessage };
}

export function safeQueryError(error: unknown): CliError {
  if (error instanceof CliError && [1, 2, 3, 4, 130].includes(error.exitCode) && !error.detail)
    return error;
  const diagnostic = safeQueryDiagnostic('Billing', error);
  return new CliError({
    code: diagnostic.errorCode,
    message: diagnostic.errorMessage,
    exitCode:
      diagnostic.errorCode === 'AUTH_REQUIRED'
        ? 2
        : diagnostic.errorCode === 'NETWORK_ERROR'
          ? 3
          : diagnostic.errorCode === 'INTERRUPTED'
            ? 130
            : 1,
  });
}

export interface BillingQueryBudget {
  requests: number;
  records: number;
  names: number;
  namesStopped?: boolean;
}

export function throwIfBillingCancelled(signal?: AbortSignal): void {
  if (signal?.aborted)
    throw new CliError({
      code: 'INTERRUPTED',
      message: 'Billing query cancelled.',
      exitCode: 130,
    });
}

/** Each context owns its deadline. Display pages can share the operation's counters. */
export class BillingQueryContext {
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private readonly stop: Promise<never>;
  private rejectStop!: (error: CliError) => void;
  private stopped: CliError | undefined;
  private readonly deadline = Date.now() + 30_000;
  private readonly timer: ReturnType<typeof setTimeout>;
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  private readonly cancel = () =>
    this.finish(
      new CliError({
        code: 'INTERRUPTED',
        message: 'Billing query cancelled.',
        exitCode: 130,
      }),
    );

  constructor(
    private readonly externalSignal?: AbortSignal,
    readonly budget: BillingQueryBudget = {
      requests: 0,
      records: 0,
      names: 0,
    },
  ) {
    this.stop = new Promise<never>((_, reject) => {
      this.rejectStop = reject;
    });
    // close() may happen after the final request, when no race is listening.
    void this.stop.catch(() => {});
    this.timer = setTimeout(
      () => this.finish(this.deadlineError()),
      Math.max(0, this.deadline - Date.now()),
    );
    externalSignal?.addEventListener('abort', this.cancel, { once: true });
    if (externalSignal?.aborted) this.cancel();
  }

  private deadlineError(): CliError {
    return new CliError({
      code: 'NETWORK_ERROR',
      message: 'Billing query exceeded the 30 second deadline.',
      exitCode: 3,
    });
  }

  throwIfStopped(): void {
    if (!this.stopped && Date.now() >= this.deadline) this.finish(this.deadlineError());
    if (this.stopped) throw this.stopped;
  }

  /** Optional metadata may expire, but an actual user cancellation is never swallowed. */
  throwIfCancelled(): void {
    throwIfBillingCancelled(this.externalSignal);
    if (this.stopped?.exitCode === 130) throw this.stopped;
  }

  private finish(error: CliError): void {
    if (this.stopped) return;
    this.stopped = error;
    this.controller.abort(error);
    this.rejectStop(error);
    clearTimeout(this.timer);
    this.externalSignal?.removeEventListener('abort', this.cancel);
  }

  private failBudget(message: string, optional: boolean): never {
    const error = protocolError(message);
    if (optional) this.budget.namesStopped = true;
    else this.finish(error);
    throw error;
  }

  async run<T>(
    request: (signal: AbortSignal) => Promise<T>,
    options: { optional?: boolean } = {},
  ): Promise<T> {
    this.throwIfStopped();
    while (this.active >= 4) {
      await Promise.race([new Promise<void>((resolve) => this.waiters.push(resolve)), this.stop]);
      this.throwIfStopped();
    }
    if (options.optional && this.budget.namesStopped)
      this.failBudget('Name lookup stopped after exceeding the billing query budget.', true);
    if (this.budget.requests >= 200)
      this.failBudget('Billing query exceeded the 200 request budget.', options.optional === true);
    this.budget.requests += 1;
    this.active += 1;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => {
          this.throwIfStopped();
          if (options.optional && this.budget.namesStopped)
            this.failBudget('Name lookup stopped after exceeding the billing query budget.', true);
          return request(this.signal);
        }),
        this.stop,
      ]);
      this.throwIfStopped();
      return result;
    } finally {
      this.active -= 1;
      this.waiters.shift()?.();
    }
  }

  runOptional<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return this.run(request, { optional: true });
  }

  consumeRecords(count: number, options: { optional?: boolean } = {}): void {
    this.throwIfStopped();
    if (!Number.isSafeInteger(count) || count < 0 || this.budget.records + count > 20_000)
      this.failBudget(
        'Billing query exceeded the 20,000 record budget.',
        options.optional === true,
      );
    this.budget.records += count;
  }

  reserveNameRequest(): boolean {
    this.throwIfStopped();
    if (this.budget.namesStopped || this.budget.names >= 50 || this.budget.requests >= 200)
      return false;
    this.budget.names += 1;
    return true;
  }

  close(): void {
    this.finish(
      new CliError({ code: 'INTERRUPTED', message: 'Billing query closed.', exitCode: 130 }),
    );
  }
}

export async function loadBillingNbid(api: ApiClient, ctx: BillingQueryContext): Promise<string> {
  const raw = queryRecord(
    await ctx.run((signal) =>
      api.callFlatApi<unknown>({
        product: 'ea-service',
        action: 'LoadHumanInfo',
        params: {},
        signal,
      }),
    ),
  );
  if (!raw || raw.Success !== true)
    throw protocolError('Billing identity response could not be verified.');
  const seller = queryRecord(queryRecord(raw.Data)?.SellerInfoDto);
  const nbid = seller?.Nbid;
  if (
    (typeof nbid !== 'string' || !nbid.trim()) &&
    (typeof nbid !== 'number' || !Number.isSafeInteger(nbid) || nbid <= 0)
  )
    throw new CliError({
      code: 'AUTH_REQUIRED',
      message: 'Billing identity is unavailable. Please sign in again.',
      exitCode: 2,
    });
  return String(nbid).trim();
}
