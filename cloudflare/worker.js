import { DurableObject } from 'cloudflare:workers';

const headers = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'};
const json = (body, status = 200) => Response.json(body, {status, headers});
const mutating = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const actions = new Set(['pause', 'scan', 'reset', 'block', 'knob', 'close', 'live']);
const readOnly = {error: 'This dashboard is read-only.'};

function publicSnapshot(saved, lastCommand) {
  if (!saved) return {read_only: true, status: 'stale', errors: ['Waiting for account updates.']};
  const state = {...saved.state};
  delete state.csrf;
  const stale = Date.now() - Date.parse(saved.received_at) > 30000;
  return {...state, read_only: true, published_at: saved.received_at,
    last_command: lastCommand,
    status: stale ? 'stale' : saved.state.status,
    errors: stale ? ['Updates paused. Showing the last received account state.'] : saved.state.errors};
}

export class DeskSnapshot extends DurableObject {
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/snapshot' && request.method === 'PUT') {
      const state = await request.json();
      if (state && typeof state === 'object') delete state.csrf;
      await this.ctx.storage.put('snapshot', {state, received_at: new Date().toISOString()});
      return json({ok: true});
    }
    if (path === '/commands' && request.method === 'GET') {
      // Public visitors cannot queue commands. Drop any leftover queue so a
      // command accepted before read-only mode cannot run after deploy.
      await this.ctx.storage.put('commands', []);
      return json({commands: []});
    }
    if (path === '/ack') {
      const result = await request.json();
      await this.ctx.storage.put('last_command', result);
      return json({ok: true});
    }
    if (path.startsWith('/api/') || mutating.has(request.method))
      return json(readOnly, 403);
    const saved = await this.ctx.storage.get('snapshot');
    return json(publicSnapshot(saved, await this.ctx.storage.get('last_command')));
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) return json({error: 'Foreign origin'}, 403);
    const desk = () => env.DESK.get(env.DESK.idFromName('paper'));
    if (url.pathname.startsWith('/internal/')) {
      if (origin || !env.PUBLISH_TOKEN || request.headers.get('Authorization') !== `Bearer ${env.PUBLISH_TOKEN}`)
        return json({error: 'Unauthorized'}, 401);
      if (url.pathname === '/internal/commands' && request.method === 'GET')
        return desk().fetch(new Request('https://desk/commands'));
      if (url.pathname === '/internal/ack' && request.method === 'POST')
        return desk().fetch(new Request('https://desk/ack', {method: 'POST', body: await request.text()}));
      if (url.pathname !== '/internal/snapshot' || request.method !== 'POST') return json({error: 'Not found'}, 404);
      if (Number(request.headers.get('content-length')) > 2000000) return json({error: 'Too large'}, 413);
      const text = await request.text();
      if (text.length > 2000000) return json({error: 'Too large'}, 413);
      let body;
      try { body = JSON.parse(text); } catch { return json({error: 'Invalid JSON'}, 400); }
      if (!body || typeof body !== 'object' || !body.book || !Array.isArray(body.trades))
        return json({error: 'Invalid account snapshot'}, 400);
      delete body.csrf;
      return desk().fetch(new Request('https://desk/snapshot', {method: 'PUT', body: JSON.stringify(body)}));
    }
    if (url.pathname === '/api/state' && request.method === 'GET')
      return desk().fetch(new Request('https://desk/snapshot'));
    if (url.pathname.startsWith('/api/')) {
      const action = url.pathname.slice(5);
      if (mutating.has(request.method) || actions.has(action)) return json(readOnly, 403);
      return json({error: 'Not found'}, 404);
    }
    if (url.pathname === '/ws') return json({error: 'Not found'}, 404);
    return env.ASSETS.fetch(request);
  }
};
