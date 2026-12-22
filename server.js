'use strict';
/* Case Discovery — standalone web app, zero dependencies.
 * Auth: Salesforce OAuth 2.0 Web Server flow with PKCE ("Log in with Salesforce" in the browser).
 * Each user signs in with their own Salesforce account; access/refresh tokens stay in server memory
 * and are never sent to the browser (the browser only gets an HttpOnly session cookie).
 * Read-only towards Salesforce. Run: start.cmd  (or: node server.js) */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { runDiscovery } = require('./lib/discovery');
const { execFile } = require('node:child_process');

// Minimal .env loader (no dotenv).
try {
  fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/).forEach(l => {
    const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
} catch (e) {}

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const APP_URL = (process.env.APP_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
const SECURE = APP_URL.startsWith('https://');
const cfg = {
  loginUrl: (process.env.SF_LOGIN_URL || 'https://orgcs.my.salesforce.com').replace(/\/+$/, ''),
  clientId: process.env.SF_CLIENT_ID || '',
  clientSecret: process.env.SF_CLIENT_SECRET || '',          // optional when the app allows PKCE without a secret
  callback: APP_URL + '/oauth/callback',
  gatewayUrl: process.env.GATEWAY_URL || 'https://eng-ai-model-gateway.sfproxy.devx-preprod.aws-esvc1-useast2.aws.sfdc.cl/v1/messages',
  gatewayKey: process.env.GATEWAY_KEY || '',
  model: process.env.MODEL || 'claude-sonnet-4-6'
};
if (!/^https:\/\/[\w.-]+\.(salesforce|force|salesforce-setup)\.com$/i.test(cfg.loginUrl)) {
  console.error('SF_LOGIN_URL must be an https Salesforce domain, e.g. https://orgcs.my.salesforce.com'); process.exit(1);
}

/* ---------------------------------------- Salesforce CLI session (no connected app needed) */
const TOKEN_MODE = !!process.env.SF_ACCESS_TOKEN;   // pasted session token (expires in hours)
const CLI_ORG = process.env.SF_CLI_ALIAS || (TOKEN_MODE ? 'token' : '');
function cliSession() {
  if (TOKEN_MODE) {
    const instanceUrl = (process.env.SF_INSTANCE_URL || cfg.loginUrl).replace(/\/+$/, '');
    if (!validSfUrl(instanceUrl)) return Promise.reject(new Error('SF_INSTANCE_URL must be an https Salesforce domain'));
    return Promise.resolve({ instanceUrl, accessToken: process.env.SF_ACCESS_TOKEN, refreshToken: '', user: { name: 'Pasted token', username: instanceUrl, orgId: '' } });
  }
  return new Promise((resolve, reject) => {
    execFile('sf', ['org', 'display', '--target-org', CLI_ORG, '--json'], { shell: true, timeout: 60000 }, (err, out) => {
      let j; try { j = JSON.parse(out); } catch (e) {}
      if (!j || !j.result || !j.result.accessToken) return reject(new Error('Could not get a session from Salesforce CLI org "' + CLI_ORG + '". Run: sf org login web --alias ' + CLI_ORG));
      const r = j.result;
      resolve({ instanceUrl: r.instanceUrl, accessToken: r.accessToken, refreshToken: '', user: { name: r.username, username: r.username, orgId: r.id } });
    });
  });
}

const PUB = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

/* --------------------------------------------------------------- sessions */
const SESSION_TTL = 8 * 3600 * 1000;
const sessions = new Map();   // sid -> { created, pending?: {state, verifier}, sf?: {instanceUrl, accessToken, refreshToken, user} }
const b64u = buf => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
setInterval(() => { const now = Date.now(); for (const [k, s] of sessions) if (now - s.created > SESSION_TTL) sessions.delete(k); }, 600000).unref();

function getSession(req) {
  const m = (req.headers.cookie || '').match(/(?:^|;\s*)cd_sid=([A-Za-z0-9_-]{43})/);
  const s = m && sessions.get(m[1]);
  if (s && Date.now() - s.created > SESSION_TTL) { sessions.delete(m[1]); return null; }
  return s ? { id: m[1], s } : null;
}
function newSession(res) {
  const id = b64u(crypto.randomBytes(32));
  const s = { created: Date.now() };
  sessions.set(id, s);
  res.setHeader('Set-Cookie', `cd_sid=${id}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_TTL / 1000}${SECURE ? '; Secure' : ''}`);
  return s;
}

/* ------------------------------------------------------------------ OAuth */
async function tokenRequest(params) {
  const body = new URLSearchParams({ client_id: cfg.clientId, ...params });
  if (cfg.clientSecret) body.set('client_secret', cfg.clientSecret);
  const r = await fetch(cfg.loginUrl + '/services/oauth2/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(20000)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j.error_description || j.error || 'Token request failed') + ` (${r.status})`);
  return j;
}
const validSfUrl = u => /^https:\/\/[\w.-]+\.(salesforce|force)\.com$/i.test(String(u || '').replace(/\/+$/, ''));

async function startLogin(req, res) {
  if (!cfg.clientId) return html(res, 500, 'Not configured', 'SF_CLIENT_ID is missing in .env. See README.md → "Create the connected app".');
  const s = (getSession(req) || {}).s || newSession(res);
  const verifier = b64u(crypto.randomBytes(48));
  const state = b64u(crypto.randomBytes(24));
  s.pending = { state, verifier, at: Date.now() };
  const u = new URL(cfg.loginUrl + '/services/oauth2/authorize');
  u.search = new URLSearchParams({
    response_type: 'code', client_id: cfg.clientId, redirect_uri: cfg.callback, scope: 'api refresh_token',
    state, code_challenge: b64u(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', prompt: 'login consent'
  }).toString();
  res.writeHead(302, { Location: u.toString() }); res.end();
}

async function finishLogin(req, res, url) {
  const ses = getSession(req), p = ses && ses.s.pending;
  const err = url.searchParams.get('error');
  if (err) {
    const d = url.searchParams.get('error_description') || err;
    const hint = /not admin approved|OAUTH_APP_ACCESS_DENIED|app_access_denied/i.test(d)
      ? 'This org only allows connected apps its admins have approved. Ask the org admin to approve / pre-authorize the "Case Discovery" connected app (README → "Getting access to OrgCS").' : '';
    return html(res, 401, 'Salesforce login failed', d + (hint ? '\n\n' + hint : ''));
  }
  const state = url.searchParams.get('state') || '', code = url.searchParams.get('code') || '';
  if (!p || !code || state.length !== p.state.length || !crypto.timingSafeEqual(Buffer.from(state), Buffer.from(p.state)) || Date.now() - p.at > 600000) {
    return html(res, 400, 'Login expired', 'The login request was invalid or took too long. Please try again.');
  }
  delete ses.s.pending;
  try {
    const t = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: cfg.callback, code_verifier: p.verifier });
    if (!validSfUrl(t.instance_url)) throw new Error('Unexpected instance URL from Salesforce');
    const who = await (await fetch(t.instance_url + '/services/oauth2/userinfo', { headers: { Authorization: 'Bearer ' + t.access_token }, signal: AbortSignal.timeout(15000) })).json();
    // Rotate the session id at login (prevents session fixation).
    sessions.delete(ses.id);
    const s = newSession(res);
    s.sf = { instanceUrl: t.instance_url, accessToken: t.access_token, refreshToken: t.refresh_token || '',
      user: { name: who.name || '', username: who.preferred_username || '', orgId: who.organization_id || '' } };
    res.writeHead(302, { Location: '/' }); res.end();
  } catch (e) { html(res, 401, 'Salesforce login failed', e.message); }
}

async function refreshFor(s) {
  if (!s.sf.refreshToken) throw new Error('Your Salesforce session expired — please log in again.');
  const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: s.sf.refreshToken });
  s.sf.accessToken = t.access_token;
  return t.access_token;
}

async function logout(req, res) {
  const ses = getSession(req);
  if (ses) {
    const tok = ses.s.sf && (ses.s.sf.refreshToken || ses.s.sf.accessToken);
    if (tok) fetch(cfg.loginUrl + '/services/oauth2/revoke', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: tok }) }).catch(() => {});
    sessions.delete(ses.id);
  }
  res.writeHead(302, { Location: '/', 'Set-Cookie': `cd_sid=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${SECURE ? '; Secure' : ''}` }); res.end();
}

/* ---------------------------------------------------------------- helpers */
function readJson(req) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.on('data', d => { b += d; if (b.length > 100000) { reject(new Error('Body too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { reject(new Error('Bad JSON')); } });
  });
}
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };
const send = (res, code, obj) => { res.writeHead(code, { ...SEC, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
const escH = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function html(res, code, title, msg) {
  res.writeHead(code, { ...SEC, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!doctype html><meta charset="utf-8"><title>${escH(title)}</title><link rel="stylesheet" href="/style.css"><main><div class="card"><h3>${escH(title)}</h3><p style="white-space:pre-wrap">${escH(msg)}</p><p><a href="/">← Back</a></p></div></main>`);
}

/* ----------------------------------------------------------------- server */
const appHost = new URL(APP_URL).host.toLowerCase();
http.createServer(async (req, res) => {
  // Only answer for our own host name (blocks DNS rebinding) and our own origin (blocks cross-site POSTs).
  const host = (req.headers.host || '').toLowerCase();
  const okHosts = [appHost, `localhost:${PORT}`, `127.0.0.1:${PORT}`];
  if (!okHosts.includes(host)) { res.writeHead(403); return res.end('Forbidden'); }
  const origin = req.headers.origin;
  if (req.method !== 'GET' && origin && origin !== APP_URL && origin !== `http://${host}`) { res.writeHead(403); return res.end('Forbidden'); }
  const url = new URL(req.url, 'http://' + host);

  try {
    if (url.pathname === '/auth/login' && req.method === 'GET') return await startLogin(req, res);
    if (url.pathname === '/oauth/callback' && req.method === 'GET') return await finishLogin(req, res, url);
    if (url.pathname === '/auth/logout' && req.method === 'POST') return await logout(req, res);
    if (url.pathname === '/auth/token' && req.method === 'POST') {
      if (!/application\/json/i.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'JSON only' });
      const b = await readJson(req);
      const token = String(b.token || '').trim().replace(/^Bearer\s+/i, '');
      if (!/^[\w.!$%*+\/=~-]{20,2000}$/.test(token)) return send(res, 400, { error: 'That does not look like a Salesforce session token (the "sid" cookie value).' });
      const instanceUrl = cfg.loginUrl;
      const r = await fetch(instanceUrl + '/services/oauth2/userinfo', { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(15000) });
      const who = await r.json().catch(() => ({}));
      if (!r.ok) return send(res, 401, { error: `Salesforce rejected the token (${r.status}). Copy a fresh "sid" cookie from ${new URL(instanceUrl).host} and try again.` });
      const old = getSession(req); if (old) sessions.delete(old.id);
      const s = newSession(res);
      s.sf = { instanceUrl, accessToken: token, refreshToken: '', user: { name: who.name || '', username: who.preferred_username || '', orgId: who.organization_id || '' } };
      return send(res, 200, { ok: true });
    }

    if (url.pathname === '/api/me' && req.method === 'GET') {
      const ses = getSession(req);
      let sf = ses && ses.s.sf;
      if (!sf && CLI_ORG) sf = await cliSession().catch(() => null);
      return send(res, 200, { loggedIn: !!sf, user: sf ? sf.user : null, instanceUrl: sf ? sf.instanceUrl : null,
        loginUrl: cfg.loginUrl, configured: !!(cfg.clientId || CLI_ORG), hasKey: !!cfg.gatewayKey });
    }
    if (url.pathname === '/api/discovery' && req.method === 'POST') {
      if (!/application\/json/i.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'JSON only' });
      const ses = getSession(req);
      let sf = ses && ses.s.sf, refresh;
      if (sf) refresh = () => refreshFor(ses.s);
      else if (CLI_ORG) { sf = await cliSession(); refresh = async () => (await cliSession()).accessToken; }
      else return send(res, 401, { error: 'Please log in with Salesforce first.' });
      const b = await readJson(req);
      const c = { ...cfg, gatewayKey: cfg.gatewayKey || String(b.gatewayKey || '').slice(0, 400) };
      const out = await runDiscovery({ instanceUrl: sf.instanceUrl, token: sf.accessToken, refresh, caseRef: String(b.caseRef || '').slice(0, 300) }, c, () => {});
      return send(res, 200, out);
    }
    if (req.method === 'GET') {
      const f = path.normalize(path.join(PUB, url.pathname === '/' ? 'index.html' : url.pathname));
      if (!f.startsWith(PUB + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { ...SEC, 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
      return fs.createReadStream(f).pipe(res);
    }
    res.writeHead(405); res.end();
  } catch (e) { send(res, 500, { error: e.message || String(e) }); }
}).listen(PORT, HOST, () => {
  console.log(`Case Discovery running → ${APP_URL}`);
  console.log(`Salesforce login: ${cfg.loginUrl}  ·  callback: ${cfg.callback}`);
  if (CLI_ORG) console.log('Using Salesforce CLI org: ' + CLI_ORG);
  else if (!cfg.clientId) console.log('⚠  SF_CLIENT_ID not set — copy .env.example to .env and fill it in (see README.md).');
});
