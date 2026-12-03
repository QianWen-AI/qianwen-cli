import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServiceContainer } from '../../../../src/services/index.js';
import type { TokenPlanPaymentResult } from '../../../../src/types/tokenplan-payment.js';
import { runCommand } from '../../../helpers/run-command.js';
import { makeMockServices } from '../../../helpers/service-container-mock.js';

type GetPaymentResult = (orderId: string, signal?: AbortSignal) => Promise<TokenPlanPaymentResult>;

const holder: { services: ServiceContainer } = { services: makeMockServices() };

vi.mock('../../../../src/services/index.js', () => ({
  createServices: () => holder.services,
}));
vi.mock('../../../../src/auth/credentials.js', () => ({
  ensureAuthenticated: vi.fn(() => ({})),
}));

const { subscriptionTokenPlanPaymentResultAction } =
  await import('../../../../src/commands/subscription/tokenplan/payment-result.js');
const { interruptActiveCommand } = await import('../../../../src/utils/command-interrupt.js');
const { ensureAuthenticated } = await import('../../../../src/auth/credentials.js');

function buildPaymentResult(program: import('commander').Command): void {
  const subscription = program.command('subscription');
  const tokenplan = subscription.command('tokenplan');
  const paymentResult = tokenplan
    .command('payment-result <order-id>')
    .option('--wait')
    .option('--format <fmt>');
  paymentResult.action(subscriptionTokenPlanPaymentResultAction(paymentResult));
}

beforeEach(() => {
  vi.clearAllMocks();
  holder.services = makeMockServices();
});

describe('subscription tokenplan payment-result parameter validation', () => {
  it.each([
    { orderId: '1234567890\n', wait: false },
    { orderId: '1234567890\n', wait: true },
    { orderId: '', wait: false },
    { orderId: 'invalid-order', wait: false },
  ])('rejects malformed order ID (%#) before auth or queries', async ({ orderId, wait }) => {
    const getPaymentResult = vi.fn<GetPaymentResult>(async (id) => ({
      orderId: id,
      status: 'succeeded',
    }));
    const waitForPaymentResult = vi.fn().mockResolvedValue({
      orderId: '1234567890',
      status: 'succeeded',
    });
    const recoverPaymentResultFromOrders = vi.fn().mockResolvedValue(null);
    holder.services = makeMockServices({
      tokenPlanPaymentService: {
        getPaymentResult,
        waitForPaymentResult,
        recoverPaymentResultFromOrders,
      },
    });

    const outcome = await runCommand(buildPaymentResult, [
      'subscription',
      'tokenplan',
      'payment-result',
      orderId,
      ...(wait ? ['--wait'] : []),
      '--format',
      'json',
    ]);

    expect(outcome.exitCode).toBe(1);
    expect(outcome.stdout).toBe('');
    expect(JSON.parse(outcome.stderr)).toMatchObject({ error: { code: 'INVALID_ARGUMENT' } });
    expect(ensureAuthenticated).not.toHaveBeenCalled();
    expect(getPaymentResult).not.toHaveBeenCalled();
    expect(waitForPaymentResult).not.toHaveBeenCalled();
    expect(recoverPaymentResultFromOrders).not.toHaveBeenCalled();
  });
});

describe('subscription tokenplan payment-result terminal precedence', () => {
  it.each([
    ['succeeded', undefined],
    ['failed', 1],
    ['cancelled', 1],
  ] as const)('keeps %s authoritative after a late interrupt', async (status, exitCode) => {
    const getPaymentResult = vi.fn<GetPaymentResult>(async (orderId, signal) => {
      expect(interruptActiveCommand()).toBe(true);
      expect(signal?.aborted).toBe(true);
      return { orderId, status };
    });
    holder.services = makeMockServices({
      tokenPlanPaymentService: {
        getPaymentResult,
        recoverPaymentResultFromOrders: vi.fn().mockResolvedValue(null),
      },
    });

    const outcome = await runCommand(buildPaymentResult, [
      'subscription',
      'tokenplan',
      'payment-result',
      '1234567890',
      '--format',
      'json',
    ]);

    expect(outcome.exitCode).toBe(exitCode);
    expect(JSON.parse(outcome.stdout)).toMatchObject({ status });
    expect(interruptActiveCommand()).toBe(false);
  });

  it('keeps an interrupted non-terminal result at exit 130', async () => {
    const getPaymentResult = vi.fn<GetPaymentResult>(async (orderId) => {
      expect(interruptActiveCommand()).toBe(true);
      return { orderId, status: 'pending' };
    });
    holder.services = makeMockServices({
      tokenPlanPaymentService: {
        getPaymentResult,
        recoverPaymentResultFromOrders: vi.fn().mockResolvedValue(null),
      },
    });

    const outcome = await runCommand(buildPaymentResult, [
      'subscription',
      'tokenplan',
      'payment-result',
      '1234567890',
      '--format',
      'json',
    ]);

    expect(outcome.exitCode).toBe(130);
    expect(JSON.parse(outcome.stdout)).toMatchObject({
      status: 'unknown',
      reason: 'interrupted',
    });
    expect(interruptActiveCommand()).toBe(false);
  });

  it('uses the one-shot order recovery result after an interrupted non-terminal query', async () => {
    const getPaymentResult = vi.fn<GetPaymentResult>(async (orderId) => {
      expect(interruptActiveCommand()).toBe(true);
      return { orderId, status: 'pending' };
    });
    const recoverPaymentResultFromOrders = vi.fn().mockResolvedValue({
      orderId: '1234567890',
      status: 'cancelled',
      reason: 'order_cancelled',
    });
    holder.services = makeMockServices({
      tokenPlanPaymentService: { getPaymentResult, recoverPaymentResultFromOrders },
    });

    const outcome = await runCommand(buildPaymentResult, [
      'subscription',
      'tokenplan',
      'payment-result',
      '1234567890',
      '--format',
      'json',
    ]);

    expect(outcome.exitCode).toBe(1);
    expect(JSON.parse(outcome.stdout)).toMatchObject({
      status: 'cancelled',
      reason: 'order_cancelled',
    });
    expect(recoverPaymentResultFromOrders).toHaveBeenCalledOnce();
    expect(interruptActiveCommand()).toBe(false);
  });
});
