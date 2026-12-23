import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isNtfyConfigured, sendAlertNotification, sendNtfyNotification } from './ntfyService';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('PORTFOLIO_NTFY_TOPIC', 'portfolio-test-topic');
  vi.stubEnv('PORTFOLIO_NTFY_SERVER', 'https://ntfy.sh');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('sendNtfyNotification', () => {
  it('skips the request when no topic is configured', async () => {
    vi.stubEnv('PORTFOLIO_NTFY_TOPIC', '');
    expect(isNtfyConfigured()).toBe(false);

    const result = await sendNtfyNotification({ title: 't', message: 'm' });

    expect(result).toEqual({ sent: false, reason: 'not-configured' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts to the configured server and topic with title, tags and priority', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, statusText: 'OK' });
    vi.stubEnv('PORTFOLIO_NTFY_SERVER', 'https://ntfy.example.test/');

    const result = await sendNtfyNotification({
      title: 'Portfolio test notification',
      message: 'hello',
      tags: ['test_tube'],
      priority: 'default',
    });

    expect(result).toEqual({ sent: true, status: 200 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://ntfy.example.test/portfolio-test-topic');
    expect(init.method).toBe('POST');
    expect(init.body).toBe('hello');
    expect(init.headers).toMatchObject({
      Title: 'Portfolio test notification',
      Tags: 'test_tube',
      Priority: 'default',
    });
  });

  it('reports a non-2xx response instead of claiming success', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 429, statusText: 'Too Many Requests' });

    const result = await sendNtfyNotification({ title: 't', message: 'm' });

    expect(result).toMatchObject({ sent: false, reason: 'http-error', status: 429 });
  });

  it('reports a network failure instead of throwing', async () => {
    fetchMock.mockRejectedValue(new Error('getaddrinfo ENOTFOUND'));

    const result = await sendNtfyNotification({ title: 't', message: 'm' });

    expect(result).toMatchObject({ sent: false, reason: 'network-error', detail: 'getaddrinfo ENOTFOUND' });
  });
});

describe('sendAlertNotification', () => {
  it('words a BRL asset in reais, not dollars', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, statusText: 'OK' });

    await sendAlertNotification({
      symbol: 'BOVA11',
      alert_type: 'value',
      threshold: 170,
      condition: 'below',
      currentPrice: 169.27,
      currency: 'BRL',
    });

    const message = String(fetchMock.mock.calls[0][1].body);
    expect(message).toContain('R$169.27');
    expect(message).toContain('R$170.00');
    expect(message).not.toMatch(/(^|\s)\$/);
  });

  it('formats a value alert with a title and tags distinct from OpenCode alerts', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, statusText: 'OK' });

    await sendAlertNotification({
      symbol: 'SPY',
      alert_type: 'value',
      threshold: 700,
      condition: 'above',
      currentPrice: 701.234,
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://ntfy.sh/portfolio-test-topic');
    expect(init.headers).toMatchObject({
      Title: 'Portfolio alert: SPY',
      Tags: 'chart_with_upwards_trend,moneybag',
      Priority: 'high',
    });
    expect(init.body).toBe('SPY is now $701.23 - above your $700.00 target.');
  });

  it('formats a percentage alert and tolerates a missing change', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, statusText: 'OK' });

    await sendAlertNotification({
      symbol: 'BTC',
      alert_type: 'percentage',
      threshold: 5,
      condition: 'below',
      currentPrice: 100,
      percentageChange: -5.25,
    });

    expect(fetchMock.mock.calls[0][1].body).toBe('BTC moved -5.25% - below your 5% target.');

    fetchMock.mockClear();
    await sendAlertNotification({
      symbol: 'BTC',
      alert_type: 'percentage',
      threshold: 5,
      condition: 'above',
      currentPrice: 100,
      percentageChange: null,
    });

    expect(fetchMock.mock.calls[0][1].body).toBe('BTC moved unknown% - above your 5% target.');
  });
});
