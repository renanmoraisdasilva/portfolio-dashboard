import { vi } from 'vitest';

export interface StubRoute {
  match: (path: string, method?: string) => boolean;
  status?: number;
  body: unknown;
}

export interface NetworkHarness {
  calls: string[];
  /** Every request that carried a body, to check what was actually sent. */
  sent: Array<{ path: string; method: string; body: unknown }>;
  routes: StubRoute[];
  offline: boolean;
}

export const network: NetworkHarness = {
  calls: [],
  sent: [],
  routes: [],
  offline: false,
};

function makeCall() {
  return async function call(
    path: string,
    init?: { params?: { query?: Record<string, unknown> }; body?: unknown },
    method = 'GET',
  ): Promise<{ data?: unknown; error?: unknown; response: Response }> {
    const url = String(path);
    network.calls.push(url);
    if (init?.body !== undefined) network.sent.push({ path: url, method, body: init.body });
    if (network.offline) throw new TypeError('Failed to fetch');

    const query = init?.params?.query;
    if (query) {
      const search = new URLSearchParams(
        Object.entries(query)
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => [k, String(v)]),
      ).toString();
      if (search) network.calls[network.calls.length - 1] = `${url}?${search}`;
    }

    const [pathname] = url.split('?');
    const route = network.routes.find((r) => r.match(pathname, method));
    if (!route) {
      const response = new Response(JSON.stringify({ error: `unstubbed ${pathname}` }), { status: 501 });
      return { error: await response.json(), response };
    }
    const status = route.status ?? 200;
    // A 204 has no body, and `Response` throws if it is given one.
    if (status === 204) return { data: undefined, response: new Response(null, { status }) };
    const response = new Response(JSON.stringify(route.body), { status });
    const payload = await response.json();
    return status >= 400 ? { error: payload, response } : { data: payload, response };
  };
}

vi.mock('openapi-fetch', () => ({
  default: (options: { baseUrl?: string } = {}) => {
    const prefix = options.baseUrl ?? '';
    const call = makeCall();
    const withMethod =
      (method: string) => (path: string, init?: { params?: { query?: Record<string, unknown> }; body?: unknown }) =>
        call(`${prefix}${path}`, init, method);
    return {
      GET: withMethod('GET'),
      POST: withMethod('POST'),
      PUT: withMethod('PUT'),
      PATCH: withMethod('PATCH'),
      DELETE: withMethod('DELETE'),
    };
  },
}));

export function stubNetwork(routes: StubRoute[]): void {
  network.routes = routes;
  network.calls = [];
  network.sent = [];
  network.offline = false;
}

export function valuationCalls(): string[] {
  return network.calls.filter((url) => url.includes('/portfolio/valuation'));
}
