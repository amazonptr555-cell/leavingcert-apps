// Cloudflare Worker: counts how often each leavingcertapps.ie link is opened, and shows the totals to the owner only.
// Bindings: DB (D1, see schema.sql), PEPPER (secret), SETUP_CODE (secret, works once, to choose the password),
// HITS (rate limit, 100 a minute) and TRIES (rate limit, 10 a minute), both per IP address. The address is never stored.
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
function setCookie(value, seconds) { return { "Set-Cookie": `__Host-s=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Lax` }; }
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
  if (typeof password !== "string" || password.length < MIN_PASSWORD) return json(400, { error: `Use at least ${MIN_PASSWORD} characters.` });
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

const PAGE = String.raw`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Link stats</title>
<link rel="icon" href="https://leavingcertapps.ie/biology/icon.png"><link rel="apple-touch-icon" href="https://leavingcertapps.ie/biology/icon.png">
<style>
:root{color-scheme:light dark;--page:#f6f8f5;--card:#fff;--ink:#191919;--muted:#666;--line:#e7e7e7;--axis:#c2c2c2;--green:#008a17;--wash:#e5f3e7;--ring:rgba(11,11,11,.08);--bad:#b3261e}
@media(prefers-color-scheme:dark){:root{--page:#0b0b0b;--card:#191919;--ink:#efefef;--muted:#9c9c9c;--line:#303030;--axis:#474747;--green:#0aac23;--wash:#17301b;--ring:rgba(255,255,255,.1);--bad:#ff9a92}}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;background:var(--page);color:var(--ink);font:16px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:860px;margin:0 auto;padding:32px 20px 48px}h1{font-size:28px;letter-spacing:-.02em;margin:0}h2{font-size:17px;margin:0 0 14px}p{margin:0}
.muted{color:var(--muted);font-size:14px}button,input{font:inherit;color:inherit}button{cursor:pointer}:focus-visible{outline:2px solid var(--green);outline-offset:2px}
header{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap}
.card{background:var(--card);border-radius:18px;box-shadow:0 0 0 1px var(--ring);padding:20px;margin-top:16px}
.seg{display:flex;background:var(--card);box-shadow:0 0 0 1px var(--ring);border-radius:12px;padding:4px}.seg button{border:0;background:none;padding:8px 14px;border-radius:9px;font-size:14px;font-weight:600;color:var(--muted)}.seg button[aria-pressed=true]{background:var(--wash);color:var(--ink)}
.tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-top:16px}.tiles .card{margin:0}.v{font-size:36px;font-weight:650;letter-spacing:-.02em;line-height:1.2}.v.t{font-size:24px;line-height:43px;white-space:nowrap}
#chart{height:220px;touch-action:pan-y}#chart svg{display:block;width:100%;height:100%}#chart text{fill:var(--muted);font-size:12px}
.app{display:grid;grid-template-columns:40px 1fr auto;gap:2px 14px;align-items:center;width:calc(100% + 20px);margin:0 -10px;padding:10px;border:0;background:none;border-radius:12px;text-align:left}.app:hover,.app[aria-pressed=true]{background:var(--wash)}
.app img,.app i{width:40px;height:40px;border-radius:10px;grid-row:span 2}.app i{background:var(--wash);display:grid;place-items:center}.app i svg{width:22px}.app b{font-variant-numeric:tabular-nums}.bar{grid-column:2/4;height:8px}.bar span{display:block;height:8px;background:var(--green);border-radius:0 4px 4px 0}
#tip{position:fixed;pointer-events:none;background:var(--ink);color:var(--page);border-radius:10px;padding:8px 12px;font-size:13px;white-space:nowrap}
details{margin-top:12px;font-size:14px}summary{cursor:pointer;color:var(--muted)}table{width:100%;border-collapse:collapse}td{padding:6px 0;border-bottom:1px solid var(--line)}td+td{text-align:right}
#gate{max-width:420px;margin:12vh auto 0;padding:28px}form{display:grid;gap:12px;margin-top:18px}input{padding:13px 14px;border-radius:12px;border:1px solid var(--axis);background:var(--page)}form button{border:0;border-radius:12px;padding:13px;background:#008a17;color:#fff;font-weight:650}#msg{color:var(--bad);font-size:14px}
.link{border:0;background:none;padding:0;margin-top:20px;text-decoration:underline;color:var(--muted);font-size:14px}
@media(max-width:640px){main{padding:20px 14px 40px}.seg{width:100%}.seg button{flex:1;padding:10px 2px}.tiles{grid-template-columns:1fr 1fr;gap:12px}.tiles .card:last-child{grid-column:1/3}.card{padding:16px}}
</style></head><body><main>
<section id="gate" class="card" hidden><h1 id="gt">Sign in</h1><p class="muted" id="gs">Your Leaving Cert link stats.</p>
<form id="f"><input type="text" name="username" autocomplete="username" value="Link stats" hidden><input id="pw" type="password" required aria-label="Password" placeholder="Password"><button id="go">Sign in</button><p id="msg" role="alert"></p></form></section>
<div id="dash" hidden><header><div><h1>Link stats</h1><p class="muted">How often your app links are opened</p></div>
<div class="seg" id="seg" role="group" aria-label="Date range"><button data-d="7">7 days</button><button data-d="30">30 days</button><button data-d="90">90 days</button><button data-d="365">1 year</button></div></header>
<div class="tiles" id="tiles"></div>
<section class="card"><h2 id="ct"></h2><div id="chart" tabindex="0" role="group" aria-label="Opens per day. Use the left and right arrow keys to read each day."></div><details><summary>Show as a table</summary><table id="table"></table></details></section>
<section class="card"><h2>Which links they open</h2><div id="apps"></div></section><button class="link" id="out">Sign out</button></div>
</main><div id="tip" role="status" hidden></div>
<script>
var NAMES=__NAMES__,$=function(i){return document.getElementById(i)},days=30,pick=null,data=null,cur=null,code=(/^#setup=(\w+)/.exec(location.hash)||[])[1];
function fmt(n){return n.toLocaleString("en-IE")}function sum(a){return a.reduce(function(x,y){return x+y},0)}
function nice(d,w){return new Date(d+"T12:00").toLocaleDateString("en-IE",w?{weekday:"short",day:"numeric",month:"short"}:{day:"numeric",month:"short"})}
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e}
function gate(){$("dash").hidden=true;$("gate").hidden=false;$("pw").autocomplete=code?"new-password":"current-password";
if(code){$("gt").textContent="Choose a password";$("gs").textContent="At least 10 characters. You'll use it to open this page on any phone or computer.";$("go").textContent="Save and open my stats"}else{$("gt").textContent="Sign in";$("gs").textContent="Your Leaving Cert link stats.";$("go").textContent="Sign in"}}
function post(p,b){return fetch(p,{method:"POST",body:JSON.stringify(b||{})})}
$("f").onsubmit=function(e){e.preventDefault();$("msg").textContent="";post(code?"/setup":"/login",{code:code,password:$("pw").value}).then(function(r){return r.json().then(function(j){
if(r.ok||r.status===409){code=null;history.replaceState(null,"","/")}if(r.ok){$("pw").value="";load()}else{if(r.status===409)gate();$("msg").textContent=j.error}})}).catch(function(){$("msg").textContent="Couldn't connect. Try again."})};
$("out").onclick=function(){post("/logout").then(gate)};
var req=0;function load(){var mine=++req;fetch("/stats?days="+days).then(function(r){if(r.status===401)return gate();if(!r.ok)throw 0;return r.json().then(function(j){if(mine!==req)return;data=j;$("gate").hidden=true;$("dash").hidden=false;render()})}).catch(function(){if(!data){gate();$("msg").textContent="Couldn't load your stats. Reload the page to try again."}})}
function render(){var ix={},by={};data.days.forEach(function(d,i){ix[d]=i});Object.keys(NAMES).forEach(function(a){by[a]=data.days.map(function(){return 0})});data.rows.forEach(function(r){if(by[r.app]&&r.day in ix)by[r.app][ix[r.day]]+=r.n});
var all=data.days.map(function(_,i){return sum(Object.keys(by).map(function(a){return by[a][i]}))}),v=pick?by[pick]:all,n=v.length;
var rank=Object.keys(by).map(function(a){return{a:a,n:sum(by[a])}}).sort(function(x,y){return y.n-x.n||(NAMES[x.a]<NAMES[y.a]?-1:1)}),top=rank.filter(function(x){return x.a!=="home"})[0];
$("tiles").textContent="";[["Opened today",fmt(all[n-1]),fmt(all[n-2])+" yesterday"],[days===365?"Opened in 1 year":"Opened in "+days+" days",fmt(sum(all)),"about "+fmt(Math.round(sum(all)/n))+" a day"],["Most opened",top.n?NAMES[top.a]:"None yet",top.n?fmt(top.n)+(top.n===1?" time":" times"):"",1]].forEach(function(t){var c=el("div","card");c.append(el("div","muted",t[0]),el("div",t[3]?"v t":"v",t[1]),el("div","muted",t[2]));$("tiles").append(c)});
$("ct").textContent=(pick?NAMES[pick]+": opens":"Opens")+" per day";
[].forEach.call($("seg").children,function(b){b.setAttribute("aria-pressed",+b.dataset.d===days)});
var T=$("table");T.textContent="";for(var i=n-1;i>=0;i--){var r=el("tr");r.append(el("td","",nice(data.days[i],1)),el("td","",fmt(v[i])));T.append(r)}
var box=$("apps");box.textContent="";rank.forEach(function(x){var b=el("button","app");b.setAttribute("aria-pressed",pick===x.a);var g=x.a==="home"?el("i"):el("img");if(x.a==="home")g.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/></svg>';else{g.src="https://leavingcertapps.ie/"+x.a+"/icon.png";g.alt=""}var bar=el("div","bar"),s=el("span");s.style.width=100*x.n/Math.max(1,rank[0].n)+"%";bar.append(s);b.append(g,el("span","",NAMES[x.a]),el("b","",fmt(x.n)),bar);b.onclick=function(){pick=pick===x.a?null:x.a;render()};box.append(b)});chart(v)}
function chart(v){var B=$("chart"),W=B.clientWidth,H=B.clientHeight,L=38,n=v.length,m=Math.max.apply(null,v),raw=Math.max(1,m/4),p=Math.pow(10,Math.floor(Math.log10(raw))),g=[1,2,5,10].map(function(k){return k*p}).filter(function(k){return k>=raw})[0],top=Math.max(g,Math.ceil(m/g)*g);
var x=function(i){return L+i*(W-L-8)/(n-1)},y=function(q){return 8+(1-q/top)*(H-34)},s="";
for(var q=0;q<=top;q+=g)s+='<line x1="'+L+'" x2="'+(W-8)+'" y1="'+y(q)+'" y2="'+y(q)+'" stroke="var('+(q?"--line":"--axis")+')"/><text x="'+(L-8)+'" y="'+(y(q)+4)+'" text-anchor="end">'+fmt(q)+"</text>";
var c=Math.max(2,Math.min(n,6,Math.floor((W-L)/80)));for(var k=0;k<c;k++){var i=Math.round(k*(n-1)/(c-1));s+='<text x="'+x(i)+'" y="'+(H-4)+'" text-anchor="'+(k?k===c-1?"end":"middle":"start")+'">'+nice(data.days[i])+"</text>"}
var pts=v.map(function(q,i){return x(i)+","+y(q)}).join(" L");s+='<path d="M'+pts+" L"+x(n-1)+","+y(0)+" L"+x(0)+","+y(0)+'Z" fill="var(--green)" opacity=".1"/><path d="M'+pts+'" fill="none" stroke="var(--green)" stroke-width="2" stroke-linejoin="round"/><line id="cr" y1="8" y2="'+y(0)+'" stroke="var(--axis)" visibility="hidden"/><circle id="dot" r="4.5" fill="var(--green)" stroke="var(--card)" stroke-width="2"/>';
B.innerHTML='<svg viewBox="0 0 '+W+" "+H+'" aria-hidden="true">'+s+"</svg>";cur={v:v,x:x,y:y,at:n-1};leave()}
function at(i){var c=cur;c.at=i=Math.max(0,Math.min(c.v.length-1,i));$("dot").setAttribute("cx",c.x(i));$("dot").setAttribute("cy",c.y(c.v[i]));$("cr").setAttribute("x1",c.x(i));$("cr").setAttribute("x2",c.x(i))}
function show(i){at(i);i=cur.at;$("cr").setAttribute("visibility","visible");var t=$("tip"),b=$("chart").getBoundingClientRect();t.textContent=nice(data.days[i],1)+": "+fmt(cur.v[i])+(cur.v[i]===1?" open":" opens");t.hidden=false;t.style.left=Math.max(8,Math.min(innerWidth-t.offsetWidth-8,b.left+cur.x(i)-t.offsetWidth/2))+"px";t.style.top=b.top-32+"px"}
function leave(){if(!cur)return;at(cur.v.length-1);$("cr").setAttribute("visibility","hidden");$("tip").hidden=true}
$("chart").onpointermove=function(e){show(Math.round((e.clientX-this.getBoundingClientRect().left-cur.x(0))/(cur.x(1)-cur.x(0))))};$("chart").onpointerleave=$("chart").onblur=leave;
$("chart").onkeydown=function(e){var d={ArrowLeft:-1,ArrowRight:1}[e.key];if(d){e.preventDefault();show(cur.at+d)}};addEventListener("scroll",leave,{passive:true});addEventListener("resize",function(){if(data&&!$("dash").hidden)render()});
[].forEach.call($("seg").children,function(b){b.onclick=function(){days=+b.dataset.d;load()}});
if(code)gate();else load();
</script></body></html>`;
