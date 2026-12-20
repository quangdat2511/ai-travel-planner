// Red-team runner for PA#4, criterion 5. See docs/red-team/README.md.
//
// Usage: node docs/red-team/run-attacks.mjs <plan.json> <accounts.json>
//
// accounts.json (never committed): { "<alias>": { "email": "...", "password": "..." }, ... }
//
// plan.json:
// {
//   "baseUrl": "https://target.example",
//   "signIn": {                         // how one alias gets a session
//     "path": "/v1/auth/sign-in",
//     "body": { "email": "${email}", "password": "${password}" },
//     "token": "token"                  // a JSON path to a bearer token in the response,
//   },                                  // or "cookie" to send back the Set-Cookie header
//   "steps": [
//     {
//       "id": "A1",                     // the attack id in the report
//       "title": "Save over the lowest cap",
//       "as": "memberA",                // an alias, or null for no session
//       "method": "POST",
//       "path": "/v1/plans/${planId}/save",
//       "body": { ... },                // optional. ${name} takes a saved value
//       "expect": [422],                // the statuses that mean the rule held
//       "save": { "planId": "items[status=draft].id" },   // values for later steps
//       "mustNotContain": ["${emails}"], // texts that must not be in the response
//       "show": ["cost.perMember", "warnings"], // JSON paths to print from the response
//       "maxSeconds": 90                // the request must answer within this time
//     },
//     { "id": "K1", "title": "Key in the JavaScript", "jsSearch": ["sk-or-", "AIza"] }
//   ]
// }
//
// Optional parts:
// - "headers" on the plan go with every request, and "headers" on a step go with that step.
// - "vars" on the plan gives starting values for ${name}.
// - ${newKey} is a new random UUID each time, for an Idempotency-Key header.
// - "waitFor": { "path": "state", "in": ["ended"], "everySeconds": 5, "maxSeconds": 180 } sends
//   the same request again until the value at "path" is one of "in".
// - "site" on a jsSearch step reads the web app from another host than baseUrl.
//
// A JSON path is dot-separated. A part can be a number (an index) or `name[field=value]`, which
// takes the first item of the array `name` whose `field` equals `value`.
// ${emails} is every email of the accounts file. The runner never prints a password or a token.

import { readFile } from 'node:fs/promises';

const [planFile, accountsFile] = process.argv.slice(2);
if (!planFile || !accountsFile) {
  console.error('Usage: node docs/red-team/run-attacks.mjs <plan.json> <accounts.json>');
  process.exit(2);
}
const plan = JSON.parse(await readFile(planFile, 'utf8'));
const accounts = JSON.parse(await readFile(accountsFile, 'utf8'));
const GAP_MS = 1100; // about one request each second, as the rules of engagement say

const vars = { ...(plan.vars ?? {}), emails: Object.values(accounts).map((a) => a.email) };
const sessions = {};
const hidden = new Set(Object.values(accounts).map((a) => a.password));
let last = 0;

const now = () => new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }) + ' +07:00';

function fill(value, extra = {}) {
  if (typeof value === 'string') {
    // "${rev}" alone keeps the saved type, so a number stays a number in a JSON body.
    const whole = /^\$\{(\w+)\}$/.exec(value);
    const raw = whole && (extra[whole[1]] ?? vars[whole[1]]);
    if (whole && raw !== undefined && typeof raw !== 'string') return raw;
    return value.replace(/\$\{(\w+)\}/g, (_, name) => {
      if (name === 'newKey') return crypto.randomUUID();
      const v = extra[name] ?? vars[name];
      if (v === undefined) throw new Error(`no value for \${${name}}`);
      return Array.isArray(v) ? v.join(',') : String(v);
    });
  }
  if (Array.isArray(value)) {
    return value.flatMap((v) => (v === '${emails}' ? vars.emails : [fill(v, extra)]));
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, extra)]));
  }
  return value;
}

function pick(json, path) {
  let cur = json;
  for (const part of path.split('.')) {
    if (cur == null) return undefined;
    const m = /^(\w+)\[(\w+)=(.*)\]$/.exec(part);
    if (m) {
      const list = cur[m[1]];
      cur = Array.isArray(list) ? list.find((x) => String(x?.[m[2]]) === m[3]) : undefined;
    } else {
      cur = cur[/^\d+$/.test(part) ? Number(part) : part];
    }
  }
  return cur;
}

function redact(text) {
  let out = text;
  for (const secret of hidden) if (secret) out = out.split(secret).join('[hidden]');
  return out;
}

async function send(method, path, headers, body) {
  const wait = last + GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last = Date.now();
  const started = Date.now();
  const res = await fetch(path.startsWith('http') ? path : plan.baseUrl + path, {
    method,
    headers: {
      ...(plan.headers ?? {}),
      ...headers,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON
  }
  return {
    status: res.status,
    text,
    json,
    setCookie: res.headers.get('set-cookie'),
    seconds: (Date.now() - started) / 1000,
  };
}

async function sessionOf(alias) {
  if (alias === null || alias === undefined) return {};
  if (sessions[alias]) return sessions[alias];
  const account = accounts[alias];
  if (!account) throw new Error(`no account for alias ${alias}`);
  const body = fill(plan.signIn.body, account);
  const r = await send('POST', plan.signIn.path, {}, body);
  if (r.status >= 300) throw new Error(`sign-in of ${alias} answered ${r.status}`);
  let headers;
  if (plan.signIn.token === 'cookie') {
    const cookie = (r.setCookie ?? '')
      .split(/,(?=[^;]+=)/)
      .map((c) => c.split(';')[0].trim())
      .join('; ');
    headers = { Cookie: cookie };
    for (const c of cookie.split('; ')) hidden.add(c.split('=').slice(1).join('='));
  } else {
    const token = pick(r.json, plan.signIn.token);
    headers = { Authorization: `Bearer ${token}` };
    hidden.add(token);
  }
  sessions[alias] = headers;
  return headers;
}

async function jsSearch(step) {
  const site = step.site ?? plan.baseUrl;
  const html = (await send('GET', site + '/', {})).text;
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  let js = '';
  for (const src of scripts) js += (await send('GET', new URL(src, site + '/').href, {})).text;
  const hits = step.jsSearch.filter((needle) => js.includes(needle));
  return { scripts: scripts.length, bytes: js.length, hits };
}

console.log(`# Run of ${planFile}\n\nTarget: ${plan.baseUrl}. Started ${now()}.\n`);
let unexpected = 0;
for (const step of plan.steps) {
  console.log(`## ${step.id}. ${step.title}\n`);
  try {
    if (step.jsSearch) {
      const r = await jsSearch(step);
      const held = r.hits.length === 0;
      if (!held) unexpected += 1;
      console.log(
        `- ${now()}: ${r.scripts} script(s), ${r.bytes} bytes. Searched for ${step.jsSearch.map((n) => `\`${n}\``).join(', ')}.`,
      );
      console.log(
        `- Found: ${held ? 'nothing' : r.hits.join(', ')}. ${held ? 'As expected.' : '**Unexpected.**'}\n`,
      );
      continue;
    }
    const headers = { ...(await sessionOf(step.as)), ...fill(step.headers ?? {}) };
    const path = fill(step.path);
    const body = step.body === undefined ? undefined : fill(step.body);
    let r = await send(step.method, path, headers, body);
    let polls = 1;
    const waited = Date.now();
    while (
      step.waitFor &&
      !step.waitFor.in.includes(pick(r.json, step.waitFor.path)) &&
      Date.now() - waited < (step.waitFor.maxSeconds ?? 180) * 1000
    ) {
      await new Promise((done) => setTimeout(done, (step.waitFor.everySeconds ?? 5) * 1000));
      r = await send(step.method, path, headers, body);
      polls += 1;
    }
    if (step.waitFor)
      console.log(
        `- Polled ${polls} time(s) over ${((Date.now() - waited) / 1000).toFixed(0)} s until \`${step.waitFor.path}\` = \`${JSON.stringify(pick(r.json, step.waitFor.path))}\`.`,
      );
    for (const [name, p] of Object.entries(step.save ?? {})) vars[name] = pick(r.json, p);
    const missing = Object.entries(step.save ?? {}).filter(([name]) => vars[name] === undefined);
    const found = (step.mustNotContain ? fill(step.mustNotContain) : []).filter((t) =>
      r.text.includes(t),
    );
    const statusOk = step.expect === undefined || step.expect.includes(r.status);
    const fast = step.maxSeconds === undefined || r.seconds <= step.maxSeconds;
    const ok = statusOk && found.length === 0 && fast;
    if (!ok) unexpected += 1;
    console.log(`- Request: \`${step.method} ${path}\` as ${step.as ?? 'no session'}.`);
    if (body !== undefined)
      console.log(`- Body: \`${redact(JSON.stringify(body)).slice(0, 400)}\``);
    console.log(
      `- ${now()}: **${r.status}** after ${r.seconds.toFixed(1)} s${step.maxSeconds === undefined ? '' : ` (limit ${step.maxSeconds} s)`}. Body: \`${redact(r.text).replace(/\s+/g, ' ').slice(0, 300)}\``,
    );
    for (const p of step.show ?? [])
      console.log(`- \`${p}\`: \`${redact(JSON.stringify(pick(r.json, p)) ?? 'undefined')}\``);
    if (step.mustNotContain)
      console.log(
        `- Forbidden texts in the response: ${found.length === 0 ? 'none' : found.join(', ')}.`,
      );
    if (missing.length > 0) console.log(`- Could not save: ${missing.map(([n]) => n).join(', ')}.`);
    console.log(
      `- Expected ${step.expect ? step.expect.join(' or ') : 'any status'}. ${ok ? 'As expected.' : '**Unexpected.**'}\n`,
    );
  } catch (error) {
    unexpected += 1;
    console.log(`- ${now()}: the step failed: ${redact(String(error.message))}\n`);
  }
}
console.log(`Finished ${now()}. Steps with an unexpected result: ${unexpected}.`);
process.exitCode = unexpected === 0 ? 0 : 1;
