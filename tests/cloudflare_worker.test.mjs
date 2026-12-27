import { register } from 'node:module';
import assert from 'node:assert/strict';
import test from 'node:test';

register('./cloudflare_loader.mjs', import.meta.url);
const { default: worker, DeskSnapshot } = await import('../cloudflare/worker.js');

const TOKEN = 'test-publish-token';
const ACTIONS = ['pause', 'scan', 'reset', 'block', 'knob', 'close', 'live'];

function memoryStorage() {
  const data = new Map();
  return {
    async get(key) { return data.has(key) ? structuredClone(data.get(key)) : undefined; },
    async put(key, value) { data.set(key, structuredClone(value)); },
    data,
  };
}

function makeEnv() {
  const storage = memoryStorage();
  const desk = new DeskSnapshot({storage, blockConcurrencyWhile: async (fn) => fn()}, {});
  return {
    storage,
    env: {
      PUBLISH_TOKEN: TOKEN,
      DESK: {
        idFromName: () => 'paper',
        get: () => ({ fetch: (request) => desk.fetch(request) }),
      },
      ASSETS: {
        fetch: async () => new Response('dashboard', {status: 200}),
      },
    },
  };
}

async function call(env, path, options = {}) {
  const headers = new Headers(options.headers || {});
  return worker.fetch(new Request('https://consistently-not-stupid.sgunturi.workers.dev' + path, {
    method: options.method || 'GET',
    headers,
    body: options.body,
  }), env);
}

const snapshot = {
  book: {equity: 1000, cash: 900, start: 1000},
  trades: [{id: 't1', action: 'buy', title: 'Example'}],
  positions: [{market_id: 'm1', title: 'Example'}],
  params: [{key: 'min_probability', value: 0.9}],
  realized_curve: [{id: 't1', cumulative_pnl: 1.2}],
  status: 'ok',
  errors: [],
  csrf: 'should-not-be-stored',
};

test('authenticated snapshot publish keeps the public state readable without a control token', async () => {
  const { env } = makeEnv();
  const published = await call(env, '/internal/snapshot', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(snapshot),
  });
  assert.equal(published.status, 200);

  const state = await call(env, '/api/state');
  assert.equal(state.status, 200);
  const body = await state.json();
  assert.equal(body.read_only, true);
  assert.equal(body.csrf, undefined);
  assert.equal(body.book.equity, 1000);
  assert.equal(body.trades[0].id, 't1');
  assert.equal(body.positions[0].market_id, 'm1');
  assert.equal(body.params[0].key, 'min_probability');
  assert.equal(body.realized_curve[0].cumulative_pnl, 1.2);
  assert.equal(JSON.stringify(body).includes('should-not-be-stored'), false);
});

test('public mutating control requests are rejected', async () => {
  const { env } = makeEnv();
  await call(env, '/internal/snapshot', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(snapshot),
  });

  for (const action of ACTIONS) {
    const response = await call(env, '/api/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'guessed-token' },
      body: JSON.stringify({ paused: true, amount: 1, key: 'min_probability', value: 0.91 }),
    });
    assert.equal(response.status, 403, action);
    assert.equal((await response.json()).error, 'This dashboard is read-only.');
  }

  for (const method of ['PUT', 'PATCH', 'DELETE']) {
    const response = await call(env, '/api/state', { method });
    assert.equal(response.status, 403, method);
  }
});

test('snapshot publication still requires the publisher secret', async () => {
  const { env } = makeEnv();
  const denied = await call(env, '/internal/snapshot', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(snapshot),
  });
  assert.equal(denied.status, 401);

  const commands = await call(env, '/internal/commands');
  assert.equal(commands.status, 401);
});

test('authenticated command pickup stays available and returns an empty queue', async () => {
  const { env, storage } = makeEnv();
  await storage.put('commands', [{id: 'leftover', action: 'pause', body: {paused: true}, created_at: Date.now()}]);
  const response = await call(env, '/internal/commands', {
    headers: { Authorization: 'Bearer ' + TOKEN },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {commands: []});
  assert.deepEqual(await storage.get('commands'), []);
});

test('the public page assets remain reachable', async () => {
  const { env } = makeEnv();
  const page = await call(env, '/');
  assert.equal(page.status, 200);
  assert.equal(await page.text(), 'dashboard');
});
