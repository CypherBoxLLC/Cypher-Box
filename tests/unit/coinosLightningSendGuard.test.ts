/**
 * A CoinOS Lightning payment that got no answer is "not confirmed", never "failed".
 *
 * Three layers are covered: the pure reader (which errors and which answers leave the outcome
 * unknown), sendCoinsViaUsername against a mocked fetch (the marker is raised at the payment step
 * and only there), and the review screen's source (the marker reaches the alert, not the
 * "try again" toast). The API module pulls in the auth store, toasts and the currency daemon,
 * none of which matter here, so they are stubbed.
 */

import fs from 'fs';
import path from 'path';

import { sendCoinsViaUsername } from '../../src/api/coinOSApis';
import {
  isCoinosLightningSendNotConfirmed,
  isGatewayStatus,
  lightningSendAnswerLeavesOutcomeUnknown,
  lightningSendErrorLeavesOutcomeUnknown,
  markLightningSendNotConfirmed,
} from '../../src/services/coinos/lightningSendGuard';

// jest hoists these above the imports; they sit here so the import block stays first for the linter.
let mockToken: string | null = 'test-token';
jest.mock('../../src/stores/authStore', () => ({
  __esModule: true,
  default: { getState: () => ({ token: mockToken, user: 'tester' }) },
}));
jest.mock('../../src/services/sessionExpiry', () => ({ expireCoinosSession: jest.fn() }));
jest.mock('react-native-simple-toast', () => ({ __esModule: true, default: { show: jest.fn(), SHORT: 0, LONG: 1 } }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined) },
}));
jest.mock('../../blue_modules/currency', () => ({ updateExchangeRate: jest.fn(), EXCHANGE_RATES_STORAGE_KEY: 'rates' }));
jest.mock('../../models/fiatUnit', () => ({ getFiatRate: jest.fn() }));
// The invoice check needs a signed invoice and has its own tests. Everything else in the module is real.
jest.mock('../../src/api/lnurlPayValidation', () => ({
  ...jest.requireActual('../../src/api/lnurlPayValidation'),
  verifyLnurlPayInvoice: jest.fn(),
}));

const abortError = () => Object.assign(new Error('Aborted'), { name: 'AbortError' });
const networkError = () => new TypeError('Network request failed');

describe('which errors leave the outcome unknown', () => {
  it('the limit on the wait', () => {
    expect(lightningSendErrorLeavesOutcomeUnknown(abortError())).toBe(true);
  });

  it('a failed connection', () => {
    expect(lightningSendErrorLeavesOutcomeUnknown(networkError())).toBe(true);
  });

  it('an error already marked', () => {
    expect(lightningSendErrorLeavesOutcomeUnknown(markLightningSendNotConfirmed())).toBe(true);
  });

  it('not an error raised before the request goes out', () => {
    expect(lightningSendErrorLeavesOutcomeUnknown(new Error('Authentication required. Please login to continue.'))).toBe(false);
    expect(lightningSendErrorLeavesOutcomeUnknown(new SyntaxError('Unexpected token I in JSON'))).toBe(false);
    expect(lightningSendErrorLeavesOutcomeUnknown(undefined)).toBe(false);
  });

  it('the marker is read from the error, and from nothing else', () => {
    expect(isCoinosLightningSendNotConfirmed(markLightningSendNotConfirmed())).toBe(true);
    expect(isCoinosLightningSendNotConfirmed(abortError())).toBe(false);
    expect(isCoinosLightningSendNotConfirmed(new Error('failed'))).toBe(false);
    expect(isCoinosLightningSendNotConfirmed(null)).toBe(false);
  });
});

describe('which answers leave the outcome unknown', () => {
  it.each(['502', '503', '504', '520', '522', '524', '527'])("a gateway's short text for %s", code => {
    expect(lightningSendAnswerLeavesOutcomeUnknown(`error code: ${code}`)).toBe(true);
    expect(isGatewayStatus(Number(code))).toBe(true);
  });

  it('covers every code the swap flow treats as pending', () => {
    const swapProvider = fs.readFileSync(path.join(__dirname, '../../src/services/lightningSwap/providers/coinos.ts'), 'utf8');
    const listed = /error code:\\s\*\(([0-9|]+)\)/.exec(swapProvider);
    expect(listed).not.toBeNull();
    for (const code of listed![1].split('|')) {
      expect(lightningSendAnswerLeavesOutcomeUnknown(`error code: ${code}`)).toBe(true);
    }
  });

  it('an HTML page', () => {
    expect(lightningSendAnswerLeavesOutcomeUnknown('<!DOCTYPE html><html><body>Bad gateway</body></html>')).toBe(true);
  });

  it('an empty body', () => {
    expect(lightningSendAnswerLeavesOutcomeUnknown('')).toBe(true);
    expect(lightningSendAnswerLeavesOutcomeUnknown('  \n')).toBe(true);
  });

  it('not a payment', () => {
    expect(lightningSendAnswerLeavesOutcomeUnknown('{"id":"p1","amount":-10000}')).toBe(false);
    expect(lightningSendAnswerLeavesOutcomeUnknown({ hash: 'lnbc1' })).toBe(false);
  });

  it("not a refusal CoinOS wrote itself, whatever words it contains", () => {
    expect(lightningSendAnswerLeavesOutcomeUnknown('Insufficient funds ⚡️9000 / 10012')).toBe(false);
    expect(lightningSendAnswerLeavesOutcomeUnknown('payment timed out')).toBe(false);
    expect(lightningSendAnswerLeavesOutcomeUnknown('error code: 500')).toBe(false);
    expect(lightningSendAnswerLeavesOutcomeUnknown('error code: 401')).toBe(false);
  });

  it('not an ordinary failure status', () => {
    for (const status of [200, 400, 401, 404, 429, 500, 501]) expect(isGatewayStatus(status)).toBe(false);
  });
});

describe('sendCoinsViaUsername', () => {
  const PAYMENTS = 'https://coinos.io/api/payments';
  const reply = (status: number, body: string) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
    json: async () => JSON.parse(body),
  });
  const payRequest = () =>
    reply(200, JSON.stringify({ tag: 'payRequest', callback: 'https://example.com/cb', minSendable: 1000, maxSendable: 100_000_000_000, metadata: '[]' }));
  const invoice = () => reply(200, JSON.stringify({ pr: 'lnbc100u1invoice' }));

  type Step = (url: string, init?: any) => Promise<any>;
  let fetchMock: jest.Mock;
  /** Recipient's server answers normally; `payment` decides what the payment request does. */
  const withPayment = (payment: Step) => {
    fetchMock.mockImplementation((url: string, init?: any) => {
      if (url === PAYMENTS) return payment(url, init);
      if (url.includes('/.well-known/lnurlp/')) return Promise.resolve(payRequest());
      return Promise.resolve(invoice());
    });
  };
  const paymentRequests = () => fetchMock.mock.calls.filter(([url]) => url === PAYMENTS).length;

  beforeEach(() => {
    mockToken = 'test-token';
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('to an address outside CoinOS', () => {
    const send = () => sendCoinsViaUsername('pay@example.com', 10_000, 'note');

    it('returns the payment as before', async () => {
      withPayment(async () => reply(200, '{"id":"p1","amount":-10000}'));
      await expect(send()).resolves.toBe('{"id":"p1","amount":-10000}');
    });

    it("returns CoinOS's own refusal as before, without the marker", async () => {
      withPayment(async () => reply(500, 'Insufficient funds ⚡️9000 / 10012'));
      await expect(send()).resolves.toBe('Insufficient funds ⚡️9000 / 10012');
    });

    it('marks the payment not confirmed when the wait ends after 45 seconds', async () => {
      jest.useFakeTimers();
      withPayment(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(abortError()));
          }),
      );
      let settled: unknown = 'waiting';
      const pending = send().then(
        value => (settled = value),
        error => (settled = error),
      );
      await jest.advanceTimersByTimeAsync(44_000);
      expect(settled).toBe('waiting');
      expect(paymentRequests()).toBe(1);
      await jest.advanceTimersByTimeAsync(1_000);
      await pending;
      expect(isCoinosLightningSendNotConfirmed(settled)).toBe(true);
    });

    it('marks it when the connection fails at the payment step', async () => {
      withPayment(async () => {
        throw networkError();
      });
      const err = await send().catch(e => e);
      expect(isCoinosLightningSendNotConfirmed(err)).toBe(true);
    });

    it.each(['error code: 504', 'error code: 524', '<html><body>502 Bad Gateway</body></html>', ''])(
      'marks it when a gateway answers instead of CoinOS: %j',
      async body => {
        withPayment(async () => reply(504, body));
        const err = await send().catch(e => e);
        expect(isCoinosLightningSendNotConfirmed(err)).toBe(true);
      },
    );

    it("does not mark it when the recipient's server does not answer: nothing was sent", async () => {
      fetchMock.mockRejectedValue(networkError());
      const err = await send().catch(e => e);
      expect(err).toBeInstanceOf(TypeError);
      expect(isCoinosLightningSendNotConfirmed(err)).toBe(false);
      expect(paymentRequests()).toBe(0);
    });

    it('does not mark it when the recipient gives no invoice', async () => {
      fetchMock.mockImplementation((url: string) =>
        Promise.resolve(url.includes('/.well-known/lnurlp/') ? payRequest() : reply(200, JSON.stringify({ status: 'ERROR', reason: 'no route' }))),
      );
      const err = await send().catch(e => e);
      expect(isCoinosLightningSendNotConfirmed(err)).toBe(false);
      expect(paymentRequests()).toBe(0);
    });

    it('does not mark it when there is no session: the request never goes out', async () => {
      mockToken = null;
      withPayment(async () => reply(200, '{"id":"p1"}'));
      const err = await send().catch(e => e);
      expect(isCoinosLightningSendNotConfirmed(err)).toBe(false);
      expect(paymentRequests()).toBe(0);
    });
  });

  describe('to another CoinOS account', () => {
    const send = () => sendCoinsViaUsername('friend@coinos.io', 10_000, 'note');

    it('returns the payment as before', async () => {
      withPayment(async () => reply(200, '{"hash":"lnbc100u1invoice","amount":-10000}'));
      await expect(send()).resolves.toEqual({ hash: 'lnbc100u1invoice', amount: -10000 });
    });

    it("keeps CoinOS's own refusal a plain failure, as before", async () => {
      withPayment(async () => reply(500, 'Insufficient funds'));
      const err = await send().catch(e => e);
      expect(err).toBeInstanceOf(SyntaxError);
      expect(isCoinosLightningSendNotConfirmed(err)).toBe(false);
    });

    it('marks it when the connection fails at the payment step', async () => {
      withPayment(async () => {
        throw networkError();
      });
      const err = await send().catch(e => e);
      expect(isCoinosLightningSendNotConfirmed(err)).toBe(true);
    });

    it.each([502, 503, 504, 524])('marks it when a gateway answers with %i', async status => {
      withPayment(async () => reply(status, `error code: ${status}`));
      const err = await send().catch(e => e);
      expect(isCoinosLightningSendNotConfirmed(err)).toBe(true);
    });

    it('does not mark it when there is no session', async () => {
      mockToken = null;
      withPayment(async () => reply(200, '{"hash":"x"}'));
      const err = await send().catch(e => e);
      expect(isCoinosLightningSendNotConfirmed(err)).toBe(false);
      expect(paymentRequests()).toBe(0);
    });
  });
});

describe('the review screen', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../src/screens/ReviewPayment/index.tsx'), 'utf8');
  const between = (from: string, to: string) => {
    const start = source.indexOf(from);
    expect(start).toBeGreaterThan(-1);
    const end = source.indexOf(to, start);
    expect(end).toBeGreaterThan(start);
    return source.slice(start, end);
  };

  it('shows the not-confirmed alert the swap screen shows, and then leaves for Home', () => {
    const alert = between('function showCoinosSendNotConfirmed()', '\n}\n');
    expect(alert).toContain('loc.cypherbox.payments.swap_amount.pending_title');
    expect(alert).toContain('loc.cypherbox.services.lightning_swap.coinos_pending');
    expect(alert).toContain('loc.cypherbox.payments.swap_amount.pending_ack');
    expect(alert).toContain("dispatchReset('HomeScreen')");
    expect(alert).toContain('cancelable: false');
  });

  it('a send to a Lightning address shows that alert, not the "try again" toast, when the payment is not confirmed', () => {
    const handler = between('await sendCoinsViaUsername(to, Number(amount), note)', '//liquid address');
    const marked = handler.indexOf('if (isCoinosLightningSendNotConfirmed(error))');
    const alert = handler.indexOf('showCoinosSendNotConfirmed()', marked);
    const otherwise = handler.indexOf('} else {', alert);
    const toast = handler.indexOf('review_payment.send_user_failed', otherwise);
    expect(marked).toBeGreaterThan(-1);
    expect(alert).toBeGreaterThan(marked);
    expect(otherwise).toBeGreaterThan(alert);
    expect(toast).toBeGreaterThan(otherwise);
    // The toast appears once, in the branch that is not the alert.
    expect(handler.split('review_payment.send_user_failed').length - 1).toBe(1);
  });

  it('a pasted invoice shows that alert for an unanswered payment and for a gateway answer', () => {
    const handler = between('response = await sendLightningPayment(invoiceText, note, amount)', 'common.send_lightning_failed');
    expect(handler).toMatch(/catch \(error\) \{[\s\S]*?if \(lightningSendErrorLeavesOutcomeUnknown\(error\)\) \{\s*showCoinosSendNotConfirmed\(\);\s*return;/);
    expect(handler).toMatch(/if \(lightningSendAnswerLeavesOutcomeUnknown\(response\)\) \{\s*showCoinosSendNotConfirmed\(\);\s*\} else if \(response\?\.startsWith\('\{'\)\)/);
  });

  it('has the three strings in both languages', () => {
    for (const file of ['en.json', 'ar.json']) {
      const strings = JSON.parse(fs.readFileSync(path.join(__dirname, '../../loc', file), 'utf8'));
      expect(strings.cypherbox.payments.swap_amount.pending_title).toEqual(expect.any(String));
      expect(strings.cypherbox.payments.swap_amount.pending_ack).toEqual(expect.any(String));
      expect(strings.cypherbox.services.lightning_swap.coinos_pending).toEqual(expect.any(String));
    }
  });
});
