import { describe, it, expect } from 'vitest';
import { classifyHttpError } from '../../src/utils/api-errors.js';
import { CliError } from '../../src/utils/errors.js';
import { EXIT_CODES } from '../../src/utils/exit-codes.js';

describe('classifyHttpError', () => {
  it('passes through existing CliError unchanged', () => {
    const err = new CliError({
      code: 'CONFIG_ERROR',
      message: 'Bad config',
      exitCode: EXIT_CODES.CONFIG_ERROR,
    });
    const result = classifyHttpError(err);
    expect(result).toBe(err);
    expect(result.code).toBe('CONFIG_ERROR');
    expect(result.message).toBe('Bad config');
  });

  it('classifies AbortError (timeout) as NETWORK_ERROR', () => {
    const err = new Error('aborted');
    err.name = 'AbortError';
    const result = classifyHttpError(err, 'https://mock-api.test.qianwenai.com/api');
    expect(result.code).toBe('NETWORK_ERROR');
    expect(result.message).toBe('Request timed out. Try again later.');
    expect(result.exitCode).toBe(EXIT_CODES.NETWORK_ERROR);
    expect(result.detail).toContain('Request timed out');
  });

  it('classifies ECONNREFUSED as NETWORK_ERROR', () => {
    const err = new Error('connect ECONNREFUSED 127.0.0.1:443');
    const result = classifyHttpError(err);
    expect(result.code).toBe('NETWORK_ERROR');
    expect(result.message).toBe('API unreachable. Check your network connection.');
    expect(result.exitCode).toBe(EXIT_CODES.NETWORK_ERROR);
  });

  it('classifies ENOTFOUND as NETWORK_ERROR', () => {
    const err = new Error('getaddrinfo ENOTFOUND api.test.qianwenai.com');
    const result = classifyHttpError(err);
    expect(result.code).toBe('NETWORK_ERROR');
    expect(result.message).toBe('API unreachable. Check your network connection.');
  });

  it('classifies a mid-stream "terminated" (undici) drop as NETWORK_ERROR', () => {
    const err = new Error('terminated');
    (err as { cause?: unknown }).cause = Object.assign(new Error('other side closed'), {
      code: 'UND_ERR_SOCKET',
    });
    const result = classifyHttpError(err);
    expect(result.code).toBe('NETWORK_ERROR');
    expect(result.exitCode).toBe(EXIT_CODES.NETWORK_ERROR);
  });

  it('classifies a reset carried on error.cause as NETWORK_ERROR', () => {
    const err = new Error('request to https://api failed');
    (err as { cause?: unknown }).cause = Object.assign(new Error('read ECONNRESET'), {
      code: 'ECONNRESET',
    });
    const result = classifyHttpError(err);
    expect(result.code).toBe('NETWORK_ERROR');
  });

  it('classifies HTTP 401 as AUTH_REQUIRED', () => {
    const err = new Error('HTTP 401: Unauthorized');
    const result = classifyHttpError(err, 'https://mock-api.test.qianwenai.com/api');
    expect(result.code).toBe('AUTH_REQUIRED');
    expect(result.message).toContain('Not authenticated');
    expect(result.exitCode).toBe(EXIT_CODES.AUTH_FAILURE);
  });

  it('classifies HTTP 403 as TOKEN_EXPIRED', () => {
    const err = new Error('HTTP 403: Forbidden');
    const result = classifyHttpError(err);
    expect(result.code).toBe('TOKEN_EXPIRED');
    expect(result.message).toContain('Token expired');
    expect(result.exitCode).toBe(EXIT_CODES.AUTH_FAILURE);
  });

  it('classifies HTTP 404 as NOT_FOUND', () => {
    const err = new Error('HTTP 404: Not Found');
    const result = classifyHttpError(err);
    expect(result.code).toBe('NOT_FOUND');
    expect(result.message).toBe('Resource not found.');
    expect(result.exitCode).toBe(EXIT_CODES.NOT_FOUND);
  });

  it('classifies HTTP 429 as RATE_LIMITED', () => {
    const err = new Error('HTTP 429: Too Many Requests');
    const result = classifyHttpError(err);
    expect(result.code).toBe('RATE_LIMITED');
    expect(result.message).toBe('Too many requests. Wait and retry.');
    expect(result.exitCode).toBe(EXIT_CODES.RATE_LIMITED);
  });

  it('classifies HTTP 500 as SERVER_ERROR', () => {
    const err = new Error('HTTP 500: Internal Server Error');
    const result = classifyHttpError(err);
    expect(result.code).toBe('SERVER_ERROR');
    expect(result.message).toBe('Server error. Try again later.');
    expect(result.exitCode).toBe(EXIT_CODES.SERVER_ERROR);
  });

  it('classifies HTTP 502 as SERVER_ERROR', () => {
    const err = new Error('HTTP 502: Bad Gateway');
    const result = classifyHttpError(err);
    expect(result.code).toBe('SERVER_ERROR');
    expect(result.exitCode).toBe(EXIT_CODES.SERVER_ERROR);
  });

  it('classifies HTTP 418 (other) as API_ERROR', () => {
    const err = new Error("HTTP 418: I'm a Teapot");
    const result = classifyHttpError(err);
    expect(result.code).toBe('API_ERROR');
    expect(result.message).toBe('API request failed.');
    expect(result.exitCode).toBe(EXIT_CODES.GENERAL_ERROR);
  });

  it('classifies "Network request failed" as NETWORK_ERROR', () => {
    const err = new Error('Network request failed: something broke');
    const result = classifyHttpError(err);
    expect(result.code).toBe('NETWORK_ERROR');
    expect(result.message).toBe('Network error. Check your connection and try again.');
  });

  it('classifies "Not authenticated" as AUTH_REQUIRED', () => {
    const err = new Error('Not authenticated. Please login first:\n\n  qianwen login');
    const result = classifyHttpError(err);
    expect(result.code).toBe('AUTH_REQUIRED');
    expect(result.message).toContain('Not authenticated');
  });

  it('classifies "API error:" as API_ERROR', () => {
    const err = new Error('API error: Something went wrong');
    const result = classifyHttpError(err);
    expect(result.code).toBe('API_ERROR');
    expect(result.message).toBe('API request failed. Try again later.');
  });

  it('classifies unknown Error as UNKNOWN_ERROR', () => {
    const err = new Error('Something unexpected');
    const result = classifyHttpError(err);
    expect(result.code).toBe('UNKNOWN_ERROR');
    expect(result.message).toBe('An unexpected error occurred.');
    expect(result.exitCode).toBe(EXIT_CODES.GENERAL_ERROR);
  });

  it('classifies a filesystem EACCES error as IO_ERROR', () => {
    const err = Object.assign(new Error("EACCES: permission denied, open '/x/y.mp3'"), {
      code: 'EACCES',
    });
    const result = classifyHttpError(err);
    expect(result.code).toBe('IO_ERROR');
    expect(result.message).toBe('Permission denied writing the output file.');
    expect(result.exitCode).toBe(EXIT_CODES.GENERAL_ERROR);
  });

  it('classifies a filesystem ENOSPC error as IO_ERROR', () => {
    const err = Object.assign(new Error('ENOSPC: no space left on device, write'), {
      code: 'ENOSPC',
    });
    const result = classifyHttpError(err);
    expect(result.code).toBe('IO_ERROR');
    expect(result.message).toBe('Cannot write the output file: no space left on device.');
  });

  it('classifies a filesystem ENOENT error (missing parent dir) as IO_ERROR', () => {
    const err = Object.assign(new Error("ENOENT: no such file or directory, mkdir '/x/y'"), {
      code: 'ENOENT',
    });
    const result = classifyHttpError(err);
    expect(result.code).toBe('IO_ERROR');
    expect(result.message).toBe(
      'Cannot write the output file: a parent directory does not exist or is not writable.',
    );
    expect(result.exitCode).toBe(EXIT_CODES.GENERAL_ERROR);
  });

  it('leaves a non-filesystem code as UNKNOWN_ERROR', () => {
    const err = Object.assign(new Error('weird failure'), { code: 'ESOMETHINGELSE' });
    const result = classifyHttpError(err);
    expect(result.code).toBe('UNKNOWN_ERROR');
  });

  it('classifies non-Error value as UNKNOWN_ERROR', () => {
    const result = classifyHttpError('string error');
    expect(result.code).toBe('UNKNOWN_ERROR');
    expect(result.message).toBe('An unexpected error occurred.');
  });

  it('surfaces a GatewayEnvelopeError server message instead of the generic fallback', () => {
    const err = Object.assign(new Error('应用类工单创建失败：缺少应用实例'), {
      name: 'GatewayEnvelopeError',
      code: '500',
    });
    const result = classifyHttpError(err);
    expect(result.code).toBe('API_ERROR');
    expect(result.message).toBe('应用类工单创建失败：缺少应用实例');
    expect(result.message).not.toBe('An unexpected error occurred.');
    expect(result.detail).toContain('[500]');
    expect(result.exitCode).toBe(EXIT_CODES.GENERAL_ERROR);
  });

  it('surfaces a GatewayBusinessError server message', () => {
    const err = Object.assign(new Error('not permitted'), {
      name: 'GatewayBusinessError',
      code: 'PERMISSION_DENIED',
    });
    const result = classifyHttpError(err);
    expect(result.code).toBe('API_ERROR');
    expect(result.message).toBe('not permitted');
  });
  it.each(['GatewayEnvelopeError', 'GatewayBusinessError'])(
    'classifies explicit authentication codes from %s',
    (name) => {
      const authCodes =
        name === 'GatewayEnvelopeError'
          ? ['401', 401, 'BailianGateway.Login.NotLogined']
          : ['BailianGateway.Login.NotLogined'];
      for (const code of authCodes) {
        const result = classifyHttpError(
          Object.assign(new Error('fixture rejection'), { name, code }),
        );
        expect(result).toMatchObject({ code: 'AUTH_REQUIRED', exitCode: 2 });
        expect(result.message).toContain('login');
      }
      for (const code of ['403', '500', 'Throttling', 'PERMISSION_DENIED', 'Unknown.NotLogined']) {
        const result = classifyHttpError(Object.assign(new Error('Login failed'), { name, code }));
        expect(result).toMatchObject({ code: 'API_ERROR', exitCode: 1 });
      }
      if (name === 'GatewayBusinessError') {
        expect(
          classifyHttpError(Object.assign(new Error('您无权查看该工单'), { name, code: '401' })),
        ).toMatchObject({ code: 'API_ERROR', exitCode: 1, message: '您无权查看该工单' });
      }
    },
  );

  it('includes URL in detail when provided', () => {
    const err = new Error('HTTP 500: Internal Server Error');
    const result = classifyHttpError(err, 'https://api.test.qianwenai.com/v2');
    expect(result.detail).toContain('https://api.test.qianwenai.com/v2');
  });

  it('includes cause chain in detail', () => {
    const cause = new Error('Root cause');
    const err = new Error('Failed to connect', { cause });
    const result = classifyHttpError(err, 'https://mock-api.test.qianwenai.com');
    expect(result.detail).toContain('Caused by: Root cause');
  });
});
