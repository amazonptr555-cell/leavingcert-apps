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
      if (url.protocol === "http:") return req.method === "GET" ? Response.redirect("https://" + url.host + "/", 301) : json(403, { error: "https only" });
      if (route === "POST /hit") return await hit(req, env, origin);
      if (route === "GET /") return page();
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

const SAFE = { "Cache-Control": "no-store", "Strict-Transport-Security": "max-age=31536000", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" };
function page() {
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16))); // only the page's own script may run
  return new Response(PAGE.replace("__NAMES__", JSON.stringify(NAMES)).replace("<script>", '<script nonce="' + nonce + '">'), { headers: {
    ...SAFE, "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY", "Cross-Origin-Opener-Policy": "same-origin",
    "Content-Security-Policy": "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'unsafe-inline'; img-src https://leavingcertapps.ie; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  } });
}
function json(status, body, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...SAFE, "Content-Type": "application/json", ...headers } });
}
function today() { return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Dublin", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); }
async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.body || []) {
    if ((size += chunk.length) > 1000) return {}; // stop reading: nothing real is this big
    chunks.push(chunk);
  }
  try { return JSON.parse(await new Blob(chunks).text()) || {}; } catch { return {}; }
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
function cookie(req) { return (/(?:^|; )__Host-s=([0-9a-f]{64})(?:;|$)/.exec(req.headers.get("Cookie") || "") || [])[1] || ""; }
function setCookie(value, seconds) { return { "Set-Cookie": "__Host-s=" + value + "; Path=/; Max-Age=" + seconds + "; Secure; HttpOnly; SameSite=Strict" }; }
// Notes the try before the password is checked, in one step, so that many tries at the same moment can't slip past the limit.
async function tooMany(env) {
  const now = Date.now(), r = await env.DB.batch([
    env.DB.prepare("DELETE FROM failures WHERE at < ?").bind(now - FAILURE_WINDOW),
    env.DB.prepare("INSERT INTO failures (at) SELECT ? WHERE (SELECT COUNT(*) FROM failures) < ?").bind(now, MAX_FAILURES),
  ]);
  return !r[1].meta.changes;
}
async function signIn(env) {
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM failures"),
    env.DB.prepare("DELETE FROM sessions WHERE expires < ?").bind(Date.now()),
    env.DB.prepare("INSERT INTO sessions (hash, expires) VALUES (?, ?)").bind(await hash(env, token), Date.now() + SESSION_DAYS * 864e5),
  ]);
  return json(200, {}, setCookie(token, SESSION_DAYS * 86400));
}

async function setup(req, env) {
  const { code, password } = await body(req);
  if (await tooMany(env)) return json(429, { error: "Too many tries. Wait 15 minutes." });
  if (!env.SETUP_CODE || typeof code !== "string" || (await hash(env, code)) !== (await hash(env, env.SETUP_CODE))) return json(401, { error: "This setup link was already used or isn't right. Sign in with your password." });
  if (typeof password !== "string" || password.length < MIN_PASSWORD) return json(400, { error: "Use at least " + MIN_PASSWORD + " characters." });
  // Does nothing if there is a password already, so the setup link works once only.
  const r = await env.DB.prepare("INSERT INTO settings (k, v) VALUES ('password', ?) ON CONFLICT DO NOTHING").bind(await hash(env, "pw:" + password)).run();
  if (r.meta.changes) await env.DB.prepare("DELETE FROM sessions").run(); // a new password signs out every device
  return r.meta.changes ? signIn(env) : json(409, { error: "A password was already chosen. Sign in with it." });
}

async function login(req, env) {
  const { password } = await body(req);
  if (await tooMany(env)) return json(429, { error: "Too many tries. Wait 15 minutes." });
  const row = await env.DB.prepare("SELECT v FROM settings WHERE k = 'password'").first();
  if (!row || typeof password !== "string" || row.v !== (await hash(env, "pw:" + password))) return json(401, { error: "Wrong password." });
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
