// The e2e server must stay offline: there is no worker, and a trade POST refreshes
// prices, so on a networked machine a live quote would change the seeded fixture
// mid-suite and make the no-quotes tests order-dependent.
const realFetch = globalThis.fetch;

globalThis.fetch = async function offlineFetch(input, init) {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const host = new URL(url).hostname;
  if (host === '127.0.0.1' || host === 'localhost' || host === '::1') {
    return realFetch(input, init);
  }
  throw new TypeError(`Outbound network disabled in e2e: ${url}`);
};
