// Cloudflare Worker: counts how often each leavingcertapps.ie link is opened, and shows the totals to the owner only.
// Bindings: DB (D1, see schema.sql), PEPPER (secret), SETUP_CODE (secret, works once, to choose the password),
// HITS (rate limit, 100 a minute) and TRIES (rate limit, 10 a minute), both per IP address. The address is never stored.
import PAGE from "./page.html";

const SITE = /^https:\/\/(www\.)?leavingcertapps\.ie$/;
const NAMES = { biology: "Biology", business: "Business", chemistry: "Chemistry", economics: "Economics", french: "French", geography: "Geography", german: "German", history: "History", "home-economics": "Home Economics", spanish: "Spanish", home: "Home page" };
const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|headless|lighthouse|curl|wget|python|monitor/i;
const SESSION_DAYS = 400, MAX_FAILURES = 20, FAILURE_WINDOW = 15 * 60e3, MIN_PASSWORD = 10;

export default {
  async fetch(req, env) {
    const url = new URL(req.url), route = req.method + " " + url.pathname, origin = req.headers.get("Origin");
    try {
      if (route === "POST /hit") return await hit(req, env, origin);
      if (route === "GET /") return new Response(PAGE.replace("__NAMES__", JSON.stringify(NAMES)), { headers: PAGE_HEADERS });
      if (route === "GET /stats") return await stats(req, env, url);
      // The rest change something, so they must come from this page itself.
      if (req.method === "POST" && origin !== url.origin) return json(403, { error: "forbidden" });
      if ((route === "POST /setup" || route === "POST /login") && !(await allowed(env.TRIES, req))) return json(429, { error: "Too many tries. Wait a minute." });
      if (route === "POST /setup") return await setup(req, env);
      if (route === "POST /login") return await login(req, env);
      if (route === "POST /logout") {
        await env.DB.prepare("DELETE FROM sessions WHERE hash = ?").bind(await hash(env, cookie(req))).run();
        return json(200, {}, setCookie("", 0));
      }
      return json(404, { error: "not found" });
    } catch (e) {
      console.error(e);
      return json(500, { error: "server error" });
    }
  },
};

const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src https://leavingcertapps.ie; connect-src 'self'; base-uri 'none'; form-action 'none'",
};
function json(status, body, headers) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers } });
}
function today() { return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Dublin", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); }
async function body(req) {
  const text = await req.text();
  try { return (text.length < 1000 && JSON.parse(text)) || {}; } catch { return {}; }
}

async function hit(req, env, origin) {
  const { app } = await body(req);
  if (!SITE.test(origin || "") || !Object.hasOwn(NAMES, app)) return new Response(null, { status: 400 });
  if (!(await allowed(env.HITS, req))) return new Response(null, { status: 429 });
  if (!BOT.test(req.headers.get("User-Agent") || "bot")) {
    await env.DB.prepare("INSERT INTO opens (day, app, n) VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET n = n + 1").bind(today(), app).run();
  }
  return new Response(null, { status: 204 });
}

async function allowed(limiter, req) { return (await limiter.limit({ key: req.headers.get("CF-Connecting-IP") || "none" })).success; }

// ---- access ----
const hex = (bytes) => [...bytes].map((x) => x.toString(16).padStart(2, "0")).join("");
async function hash(env, value) {
  const enc = new TextEncoder(), key = await crypto.subtle.importKey("raw", enc.encode(env.PEPPER), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(value))));
}
function cookie(req) { return (/(?:^|; )__Host-s=([0-9a-f]+)/.exec(req.headers.get("Cookie") || "") || [])[1] || ""; }
function setCookie(value, seconds) { return { "Set-Cookie": "__Host-s=" + value + "; Path=/; Max-Age=" + seconds + "; Secure; HttpOnly; SameSite=Lax" }; }
async function tooMany(env) {
  const r = await env.DB.batch([env.DB.prepare("DELETE FROM failures WHERE at < ?").bind(Date.now() - FAILURE_WINDOW), env.DB.prepare("SELECT COUNT(*) AS n FROM failures")]);
  return r[1].results[0].n >= MAX_FAILURES;
}
async function refuse(env, error) {
  await env.DB.prepare("INSERT INTO failures (at) VALUES (?)").bind(Date.now()).run();
  return json(401, { error });
}
async function signIn(env) {
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires < ?").bind(Date.now()),
    env.DB.prepare("INSERT INTO sessions (hash, expires) VALUES (?, ?)").bind(await hash(env, token), Date.now() + SESSION_DAYS * 864e5),
  ]);
  return json(200, {}, setCookie(token, SESSION_DAYS * 86400));
}

async function setup(req, env) {
  const { code, password } = await body(req);
  if (await tooMany(env)) return json(429, { error: "Too many tries. Wait 15 minutes." });
  if (!env.SETUP_CODE || typeof code !== "string" || (await hash(env, code)) !== (await hash(env, env.SETUP_CODE))) return refuse(env, "This setup link isn't right.");
  if (typeof password !== "string" || password.length < MIN_PASSWORD) return json(400, { error: "Use at least " + MIN_PASSWORD + " characters." });
  // Does nothing if there is a password already, so the setup link works once only.
  const r = await env.DB.prepare("INSERT INTO settings (k, v) VALUES ('password', ?) ON CONFLICT DO NOTHING").bind(await hash(env, "pw:" + password)).run();
  return r.meta.changes ? signIn(env) : json(409, { error: "A password was already chosen. Sign in with it." });
}

async function login(req, env) {
  const { password } = await body(req);
  if (await tooMany(env)) return json(429, { error: "Too many tries. Wait 15 minutes." });
  const row = await env.DB.prepare("SELECT v FROM settings WHERE k = 'password'").first();
  if (!row || typeof password !== "string" || row.v !== (await hash(env, "pw:" + password))) return refuse(env, "Wrong password.");
  return signIn(env);
}

async function stats(req, env, url) {
  const token = cookie(req);
  if (!token || !(await env.DB.prepare("SELECT 1 FROM sessions WHERE hash = ? AND expires > ?").bind(await hash(env, token), Date.now()).first())) return json(401, { error: "sign in" });
  const n = Math.min(365, Math.max(7, parseInt(url.searchParams.get("days"), 10) || 30)), end = new Date(today() + "T12:00:00Z"), days = [];
  for (let i = n - 1; i >= 0; i--) days.push(new Date(end - i * 864e5).toISOString().slice(0, 10));
  const { results } = await env.DB.prepare("SELECT day, app, n FROM opens WHERE day >= ?").bind(days[0]).all();
  return json(200, { days, rows: results });
}
