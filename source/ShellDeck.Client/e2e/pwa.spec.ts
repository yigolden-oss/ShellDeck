import { expect, test } from '@playwright/test';

test('web app manifest is served with install metadata', async ({ request }) => {
  const response = await request.get('/manifest.webmanifest');
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toContain('no-cache');
  const manifest = await response.json() as {
    name: string; display: string; start_url: string; icons: { sizes?: string; purpose?: string }[];
  };
  expect(manifest.name).toBe('ShellDeck');
  expect(manifest.display).toBe('standalone');
  expect(manifest.start_url).toBe('/');
  expect(manifest.icons.some(icon => icon.sizes === '192x192')).toBe(true);
  expect(manifest.icons.some(icon => icon.sizes === '512x512' && icon.purpose === 'maskable')).toBe(true);
});

test('service worker script is reachable and never cached', async ({ request }) => {
  const response = await request.get('/sw.js');
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toContain('no-cache');
});

test('index.html is revalidated so new builds are discovered', async ({ request }) => {
  const response = await request.get('/');
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toContain('no-cache');
});

test('hashed assets are cached immutably', async ({ request }) => {
  const page = await (await request.get('/')).text();
  const asset = /src="(\/assets\/[^"]+\.js)"/.exec(page)?.[1];
  expect(asset).toBeTruthy();
  const response = await request.get(asset!);
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toContain('immutable');
});

test('precompressed variants are readable by the service account', async ({ request }) => {
  // The endpoints manifest negotiates .br/.gz variants for browsers that send Accept-Encoding.
  // A publish that loses read bits on those files turns every compressed request into a 500.
  const page = await (await request.get('/')).text();
  const assets = [
    '/sw.js',
    '/manifest.webmanifest',
    /src="(\/assets\/[^"]+\.js)"/.exec(page)?.[1],
  ].filter((value): value is string => Boolean(value));
  for (const asset of assets) {
    const response = await request.get(asset, { headers: { 'Accept-Encoding': 'gzip, br' } });
    expect(response.status(), `${asset} with Accept-Encoding: gzip, br`).toBe(200);
  }
});

test('the browser registers the service worker', async ({ page }) => {
  await page.goto('/');
  const scope = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    return registration.scope;
  });
  expect(scope).toContain('/');
});
