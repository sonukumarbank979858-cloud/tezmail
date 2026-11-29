import { STATIC } from "./static.js";
// TezMail — receive-only temporary email on Cloudflare (Email Routing + Worker + D1)
const WORDS = ["raju","tez","chai","sonu","mitra","dost","pinku","golu","babu","moti","sitara","chanda","suraj","bijli","tota","mor","kela","aam","gulab","neem"];
const NAME_RE = /^[a-z0-9][a-z0-9._-]{2,29}$/;
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const now = () => Math.floor(Date.now() / 1000);
const rand = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map(b => (b % 36).toString(36)).join("");
const domains = (env) => env.DOMAINS.split(",").map(s => s.trim().toLowerCase()).filter(Boolean);

async function limited(env, key, max, windowSec) {
  const w = Math.floor(now() / windowSec);
  const row = await env.DB.prepare("SELECT count, window FROM ratelimit WHERE key=?").bind(key).first();
  if (!row || row.window !== w) {
    await env.DB.prepare("INSERT OR REPLACE INTO ratelimit(key,count,window) VALUES(?,1,?)").bind(key, w).run();
    return false;
  }
  if (row.count >= max) return true;
  await env.DB.prepare("UPDATE ratelimit SET count=count+1 WHERE key=?").bind(key).run();
  return false;
}

async function owns(env, token, address) {
  if (!token || !address) return false;
  const r = await env.DB.prepare("SELECT 1 FROM addresses WHERE address=? AND token=? AND deleted=0").bind(address, token).first();
  return !!r;
}

async function createAddress(env, token, name, domain) {
  const doms = domains(env);
  if (!doms.includes(domain)) domain = doms[0];
  for (let i = 0; i < 6; i++) {
    const local = name || (WORDS[Math.floor(Math.random() * WORDS.length)] + rand(5));
    if (!NAME_RE.test(local)) return { error: "bad_name" };
    const address = `${local}@${domain}`;
    // Deleted addresses stay in the table, so they are never handed out again.
    const exists = await env.DB.prepare("SELECT 1 FROM addresses WHERE address=?").bind(address).first();
    if (exists) { if (name) return { error: "taken" }; continue; }
    await env.DB.prepare("INSERT INTO addresses(address,token,created_at) VALUES(?,?,?)").bind(address, token, now()).run();
    return { address };
  }
  return { error: "try_again" };
}

async function api(req, env, url) {
  const ip = req.headers.get("cf-connecting-ip") || "0";
  const token = req.headers.get("x-token") || "";
  const p = url.pathname;
  if (await limited(env, "ip:" + ip, 300, 60)) return json({ error: "slow_down" }, 429);

  if (p === "/api/domains") return json({ domains: domains(env) });
  if (p.startsWith("/api/p/")) return premiumApi(req, env, url);

  if (p === "/api/new" && req.method === "POST") {
    if (await limited(env, "new:" + ip, 20, 3600)) return json({ error: "too_many_addresses" }, 429);
    const body = await req.json().catch(() => ({}));
    const t = token && token.length >= 32 ? token : rand(40);
    // Choosing your own name is a Premium feature; free addresses are random.
    const r = await createAddress(env, t, "", String(body.domain || "").toLowerCase());
    if (r.error) return json(r, 400);
    return json({ address: r.address, token: t });
  }

  if (p === "/api/addresses") {
    if (!token) return json({ addresses: [] });
    const { results } = await env.DB.prepare("SELECT address, created_at FROM addresses WHERE token=? AND deleted=0 ORDER BY created_at DESC").bind(token).all();
    return json({ addresses: results });
  }

  const address = (url.searchParams.get("address") || "").toLowerCase();
  if (!(await owns(env, token, address))) return json({ error: "not_found" }, 404);

  if (p === "/api/inbox") {
    const { results } = await env.DB.prepare("SELECT id, sender, subject, received_at, size, seen FROM messages WHERE address=? ORDER BY received_at DESC LIMIT 100").bind(address).all();
    return json({ messages: results });
  }
  if (p === "/api/message") {
    const id = url.searchParams.get("id");
    const m = await env.DB.prepare("SELECT id, sender, subject, received_at, raw FROM messages WHERE address=? AND id=?").bind(address, id).first();
    if (!m) return json({ error: "not_found" }, 404);
    await env.DB.prepare("UPDATE messages SET seen=1 WHERE id=?").bind(id).run();
    return json(m);
  }
  if (p === "/api/message/delete" && req.method === "POST") {
    await env.DB.prepare("DELETE FROM messages WHERE address=? AND id=?").bind(address, url.searchParams.get("id")).run();
    return json({ ok: true });
  }
  if (p === "/api/delete" && req.method === "POST") {
    const pr = await env.DB.prepare("SELECT premium FROM addresses WHERE address=?").bind(address).first();
    if (pr && pr.premium) return json({ error: "premium_address" }, 400);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM messages WHERE address=?").bind(address),
      env.DB.prepare("UPDATE addresses SET deleted=1, token='' WHERE address=?").bind(address),
    ]);
    return json({ ok: true });
  }
  if (p === "/api/report" && req.method === "POST") {
    const b = await req.json().catch(() => ({}));
    await env.DB.prepare("INSERT INTO reports(address,message_id,reason,created_at) VALUES(?,?,?,?)").bind(address, String(b.id || ""), String(b.reason || "").slice(0, 500), now()).run();
    return json({ ok: true });
  }
  return json({ error: "unknown" }, 404);
}


// ---------- Premium (Google sign-in only here; payments by country) ----------
const LIFETIME = 4102444800; // year 2100
const hex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
async function hmacHex(secret, msg) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)));
}
function safeEq(a, b) { a = String(a); b = String(b); if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
const days = (env) => parseInt(env.PREMIUM_DAYS || "30", 10);

async function getUser(env, email) {
  let u = await env.DB.prepare("SELECT * FROM users WHERE email=?").bind(email).first();
  if (!u) {
    await env.DB.prepare("INSERT OR IGNORE INTO users(email,created_at) VALUES(?,?)").bind(email, now()).run();
    u = await env.DB.prepare("SELECT * FROM users WHERE email=?").bind(email).first();
  }
  return u;
}
async function extendPremium(env, email, d, provider, ref, amount, currency) {
  const done = await env.DB.prepare("SELECT status FROM payments WHERE ref=?").bind(ref).first();
  if (done && done.status === "paid") return false;   // already counted
  const u = await getUser(env, email);
  const until = Math.max(now(), u.premium_until || 0) + d * 86400;
  await env.DB.batch([
    env.DB.prepare("INSERT OR REPLACE INTO payments(ref,email,provider,amount,currency,status,days,created_at) VALUES(?,?,?,?,?,'paid',?,?)").bind(ref, email, provider, amount, currency, d, now()),
    env.DB.prepare("UPDATE users SET premium_until=? WHERE email=?").bind(until, email),
  ]);
  return true;
}
function priceFor(env, country) {
  const india = country === "IN";
  return india
    ? { currency: "INR", amount: parseInt(env.PRICE_INR || "49", 10), provider: "razorpay" }
    : { currency: "USD", amount: parseFloat(env.PRICE_USD || "2"), provider: env.RAZORPAY_INTL === "1" ? "razorpay" : "lemonsqueezy" };
}

async function premiumApi(req, env, url) {
  const p = url.pathname, country = (req.cf && req.cf.country) || "XX";
  if (p === "/api/p/info") {
    return json({ country, price: priceFor(env, country), days: days(env),
      providers: { razorpay: !!(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET), lemonsqueezy: !!(env.LEMON_API_KEY && env.LEMON_STORE_ID && env.LEMON_VARIANT_ID) },
      domains: domains(env) });
  }
  const who = await verifyIdToken(env, (req.headers.get("authorization") || "").replace(/^Bearer /, "")).catch(() => null);
  if (!who) return json({ error: "login_required" }, 401);
  const email = String(who.email).toLowerCase();
  const u = await getUser(env, email);
  const active = (u.premium_until || 0) > now();

  if (p === "/api/p/me") {
    return json({ email, active, premium_until: u.premium_until || 0, lifetime: (u.premium_until || 0) >= LIFETIME,
      address: u.address || null, token: active ? (u.token || null) : null });
  }
  if (p === "/api/p/claim" && req.method === "POST") {
    if (!active) return json({ error: "not_premium" }, 403);
    if (u.address) return json({ error: "already_have", address: u.address }, 400);
    const b = await req.json().catch(() => ({}));
    const local = String(b.name || "").toLowerCase().trim();
    const doms = domains(env); const dom = doms.includes(String(b.domain || "").toLowerCase()) ? String(b.domain).toLowerCase() : doms[0];
    if (!NAME_RE.test(local)) return json({ error: "bad_name" }, 400);
    const address = `${local}@${dom}`;
    if (await env.DB.prepare("SELECT 1 FROM addresses WHERE address=?").bind(address).first()) return json({ error: "taken" }, 400);
    const tok = rand(40);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO addresses(address,token,created_at,owner,premium) VALUES(?,?,?,?,1)").bind(address, tok, now(), email),
      env.DB.prepare("UPDATE users SET address=?, token=? WHERE email=?").bind(address, tok, email),
    ]);
    return json({ address, token: tok });
  }
  if (p === "/api/p/check" ) {   // is a name free?
    const a = `${String(url.searchParams.get("name") || "").toLowerCase()}@${domains(env)[0]}`;
    const t = await env.DB.prepare("SELECT 1 FROM addresses WHERE address=?").bind(a).first();
    return json({ address: a, free: !t });
  }
  // --- Razorpay (India: UPI, cards, netbanking) ---
  if (p === "/api/p/rzp/order" && req.method === "POST") {
    if (!env.RAZORPAY_KEY_ID) return json({ error: "payments_off" }, 503);
    const pr = priceFor(env, country);
    const cur = pr.provider === "razorpay" ? pr.currency : "INR";
    const amt = Math.round((cur === "INR" ? parseInt(env.PRICE_INR || "49", 10) : pr.amount) * 100);
    const r = await fetch("https://api.razorpay.com/v1/orders", { method: "POST",
      headers: { "content-type": "application/json", authorization: "Basic " + btoa(env.RAZORPAY_KEY_ID + ":" + env.RAZORPAY_KEY_SECRET) },
      body: JSON.stringify({ amount: amt, currency: cur, receipt: "tz" + rand(10), notes: { email } }) });
    const o = await r.json();
    if (!o.id) return json({ error: "gateway" }, 502);
    await env.DB.prepare("INSERT INTO payments(ref,email,provider,amount,currency,status,days,created_at) VALUES(?,?,'razorpay',?,?,'created',?,?)").bind(o.id, email, amt, cur, days(env), now()).run();
    return json({ order_id: o.id, amount: amt, currency: cur, key: env.RAZORPAY_KEY_ID, email });
  }
  if (p === "/api/p/rzp/verify" && req.method === "POST") {
    const b = await req.json().catch(() => ({}));
    const row = await env.DB.prepare("SELECT * FROM payments WHERE ref=? AND email=?").bind(String(b.order_id || ""), email).first();
    if (!row) return json({ error: "no_order" }, 400);
    const sig = await hmacHex(env.RAZORPAY_KEY_SECRET, b.order_id + "|" + b.payment_id);
    if (!safeEq(sig, b.signature)) return json({ error: "bad_signature" }, 400);
    await extendPremium(env, email, row.days || days(env), "razorpay", row.ref, row.amount, row.currency);
    return json({ ok: true });
  }
  // --- Lemon Squeezy (outside India: cards, PayPal; handles tax) ---
  if (p === "/api/p/lemon/checkout" && req.method === "POST") {
    if (!env.LEMON_API_KEY) return json({ error: "payments_off" }, 503);
    const r = await fetch("https://api.lemonsqueezy.com/v1/checkouts", { method: "POST",
      headers: { accept: "application/vnd.api+json", "content-type": "application/vnd.api+json", authorization: "Bearer " + env.LEMON_API_KEY },
      body: JSON.stringify({ data: { type: "checkouts",
        attributes: { checkout_data: { email, custom: { email } }, product_options: { redirect_url: url.origin + "/premium.html?paid=1" } },
        relationships: { store: { data: { type: "stores", id: String(env.LEMON_STORE_ID) } }, variant: { data: { type: "variants", id: String(env.LEMON_VARIANT_ID) } } } } }) });
    const o = await r.json();
    const link = o && o.data && o.data.attributes && o.data.attributes.url;
    return link ? json({ url: link }) : json({ error: "gateway" }, 502);
  }
  return json({ error: "unknown" }, 404);
}

async function lemonWebhook(req, env) {
  const raw = await req.text();
  const sig = await hmacHex(env.LEMON_WEBHOOK_SECRET || "", raw);
  if (!env.LEMON_WEBHOOK_SECRET || !safeEq(sig, req.headers.get("x-signature") || "")) return json({ error: "bad_signature" }, 401);
  const ev = JSON.parse(raw);
  const name = ev.meta && ev.meta.event_name;
  const email = String((ev.meta && ev.meta.custom_data && ev.meta.custom_data.email) || "").toLowerCase();
  const a = (ev.data && ev.data.attributes) || {};
  if (name === "order_created" && a.status === "paid" && email)
    await extendPremium(env, email, days(env), "lemonsqueezy", "ls_" + ev.data.id, a.total, a.currency);
  return json({ ok: true });
}

// ---------- Admin API (Firebase Google sign-in, one allowed email) ----------
let JWKS = null, JWKS_AT = 0;
const b64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), c => c.charCodeAt(0));
async function verifyIdToken(env, idToken, allowPassword) {
  const [h, p, sig] = (idToken || "").split(".");
  if (!sig) return null;
  const header = JSON.parse(new TextDecoder().decode(b64u(h)));
  const payload = JSON.parse(new TextDecoder().decode(b64u(p)));
  if (Date.now() - JWKS_AT > 3600e3 || !JWKS) {
    JWKS = (await (await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com")).json()).keys;
    JWKS_AT = Date.now();
  }
  const jwk = JWKS.find(k => k.kid === header.kid);
  if (!jwk || header.alg !== "RS256") return null;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64u(sig), new TextEncoder().encode(h + "." + p));
  const t = now();
  if (!ok || payload.aud !== env.FIREBASE_PROJECT_ID || payload.iss !== "https://securetoken.google.com/" + env.FIREBASE_PROJECT_ID) return null;
  if (payload.exp < t || payload.iat > t + 300) return null;
  const pw = allowPassword && payload.firebase && payload.firebase.sign_in_provider === "password";
  if (!payload.email || (!payload.email_verified && !pw)) return null;
  return payload;
}
async function verifyFirebase(env, idToken) {
  const u = await verifyIdToken(env, idToken, true).catch(() => null);
  if (!u || String(u.email).toLowerCase() !== env.ADMIN_EMAIL.toLowerCase()) return null;
  return u;
}
function cors(env, res) {
  const h = new Headers(res.headers);
  h.set("access-control-allow-origin", env.ADMIN_ORIGIN || "*");
  h.set("access-control-allow-headers", "authorization, content-type");
  h.set("access-control-allow-methods", "GET, POST, OPTIONS");
  return new Response(res.body, { status: res.status, headers: h });
}
async function adminApi(req, env, url) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  const tok = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
  const user = await verifyFirebase(env, tok);
  if (!user) return json({ error: "forbidden" }, 403);
  const p = url.pathname, DB = env.DB, day = now() - 86400;
  if (p === "/admin/stats") {
    const q = (s, ...b) => DB.prepare(s).bind(...b).first();
    return json({
      addresses: (await q("SELECT COUNT(*) c FROM addresses WHERE deleted=0")).c,
      addresses_24h: (await q("SELECT COUNT(*) c FROM addresses WHERE created_at>?", day)).c,
      deleted: (await q("SELECT COUNT(*) c FROM addresses WHERE deleted=1")).c,
      messages: (await q("SELECT COUNT(*) c FROM messages")).c,
      messages_24h: (await q("SELECT COUNT(*) c FROM messages WHERE received_at>?", day)).c,
      reports: (await q("SELECT COUNT(*) c FROM reports")).c,
      premium: (await q("SELECT COUNT(*) c FROM users WHERE premium_until>?", now())).c,
      domains: domains(env),
    });
  }
  if (p === "/admin/addresses") {
    const s = "%" + (url.searchParams.get("q") || "").toLowerCase() + "%";
    const { results } = await DB.prepare("SELECT a.address, a.created_at, a.deleted, (SELECT COUNT(*) FROM messages m WHERE m.address=a.address) msgs FROM addresses a WHERE a.address LIKE ? ORDER BY a.created_at DESC LIMIT 200").bind(s).all();
    return json({ addresses: results });
  }

  if (p === "/admin/messages") {
    const addr = (url.searchParams.get("address") || "").toLowerCase();
    const where = addr ? "WHERE address=?" : "";
    const stmt = DB.prepare("SELECT id,address,sender,subject,received_at,size,seen FROM messages " + where + " ORDER BY received_at DESC LIMIT 300");
    const { results } = await (addr ? stmt.bind(addr) : stmt).all();
    return json({ messages: results });
  }
  if (p === "/admin/message") {
    const m = await DB.prepare("SELECT id,address,sender,subject,received_at,raw FROM messages WHERE id=?").bind(url.searchParams.get("id")).first();
    if (!m) return json({ error: "not_found" }, 404);
    return json(m);
  }
  if (p === "/admin/message/delete" && req.method === "POST") {
    await DB.prepare("DELETE FROM messages WHERE id=?").bind(url.searchParams.get("id")).run();
    return json({ ok: true });
  }
  if (p === "/admin/address/delete" && req.method === "POST") {
    // Soft delete: the address stays reserved so it is never handed out again.
    const a = (url.searchParams.get("address") || "").toLowerCase();
    await DB.batch([
      DB.prepare("DELETE FROM messages WHERE address=?").bind(a),
      DB.prepare("UPDATE addresses SET deleted=1, token='' WHERE address=?").bind(a),
      DB.prepare("UPDATE users SET address=NULL, token=NULL WHERE address=?").bind(a),
    ]);
    return json({ ok: true });
  }
  if (p === "/admin/users") {
    const s = "%" + (url.searchParams.get("q") || "").toLowerCase() + "%";
    const { results } = await DB.prepare("SELECT email, premium_until, address, granted_by, created_at FROM users WHERE email LIKE ? OR IFNULL(address,'') LIKE ? ORDER BY premium_until DESC, created_at DESC LIMIT 300").bind(s, s).all();
    return json({ users: results, now: now() });
  }
  if (p === "/admin/payments") {
    const { results } = await DB.prepare("SELECT * FROM payments ORDER BY created_at DESC LIMIT 300").all();
    return json({ payments: results });
  }
  if (p === "/admin/premium/grant" && req.method === "POST") {
    // Give Premium free. days=0 means lifetime. Works before the user has ever signed in.
    const b = await req.json().catch(() => ({}));
    const email = String(b.email || "").toLowerCase().trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "bad_email" }, 400);
    const d = parseInt(b.days || "0", 10);
    const u = await getUser(env, email);
    const until = d > 0 ? Math.max(now(), u.premium_until || 0) + d * 86400 : LIFETIME;
    await DB.batch([
      DB.prepare("UPDATE users SET premium_until=?, granted_by='admin' WHERE email=?").bind(until, email),
      DB.prepare("INSERT INTO payments(ref,email,provider,amount,currency,status,days,created_at) VALUES(?,?,'admin',0,'',?,?,?)").bind("adm_" + rand(12), email, "paid", d, now()),
    ]);
    return json({ ok: true, premium_until: until });
  }
  if (p === "/admin/premium/revoke" && req.method === "POST") {
    const b = await req.json().catch(() => ({}));
    await DB.prepare("UPDATE users SET premium_until=0 WHERE email=?").bind(String(b.email || "").toLowerCase()).run();
    return json({ ok: true });
  }
  if (p === "/admin/reports") {
    const { results } = await DB.prepare("SELECT r.*, m.sender, m.subject FROM reports r LEFT JOIN messages m ON m.id=r.message_id ORDER BY r.created_at DESC LIMIT 200").all();
    return json({ reports: results });
  }
  if (p === "/admin/report/dismiss" && req.method === "POST") {
    await DB.prepare("DELETE FROM reports WHERE id=?").bind(url.searchParams.get("id")).run();
    return json({ ok: true });
  }
  if (p === "/admin/block" && req.method === "POST") {
    const a = (url.searchParams.get("address") || "").toLowerCase();
    await DB.batch([
      DB.prepare("DELETE FROM messages WHERE address=?").bind(a),
      DB.prepare("UPDATE addresses SET deleted=1, token='' WHERE address=?").bind(a),
    ]);
    return json({ ok: true });
  }
  return json({ error: "unknown" }, 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/admin/")) {
      try { return cors(env, await adminApi(req, env, url)); } catch (e) { return cors(env, json({ error: "server" }, 500)); }
    }
    if (url.pathname === "/api/lemon/webhook" && req.method === "POST") {
      try { return await lemonWebhook(req, env); } catch (e) { return json({ error: "server" }, 500); }
    }
    if (url.pathname.startsWith("/api/")) {
      try { return await api(req, env, url); } catch (e) { return json({ error: "server", detail: String(e) }, 500); }
    }
    if (env.ADMIN_PATH && url.pathname === "/" + env.ADMIN_PATH) {
      return new Response(STATIC["__panel__"], { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer" } });
    }
    if (url.pathname.startsWith("/__")) return new Response("Not found", { status: 404 });
    return serveStatic(url.pathname);
  },

  async email(message, env) {
    const to = String(message.to).toLowerCase();
    const known = await env.DB.prepare("SELECT premium, owner FROM addresses WHERE address=? AND deleted=0").bind(to).first();
    if (!known) { message.setReject("Address not found"); return; }
    if (known.premium) {   // a Premium address receives mail only while its owner's Premium is active
      const o = await env.DB.prepare("SELECT premium_until FROM users WHERE email=?").bind(known.owner).first();
      if (!o || o.premium_until <= now()) { message.setReject("Address inactive"); return; }
    }
    const max = parseInt(env.MAX_MAIL_BYTES || "2000000", 10);
    if (message.rawSize > max) { message.setReject("Message too large"); return; }
    const raw = await new Response(message.raw).text();
    const subject = message.headers.get("subject") || "";
    await env.DB.prepare("INSERT INTO messages(id,address,sender,subject,received_at,size,raw) VALUES(?,?,?,?,?,?,?)")
      .bind(crypto.randomUUID(), to, String(message.from), subject.slice(0, 300), now(), message.rawSize, raw).run();
  },

  // Daily cleanup: free mails older than 7 days, Premium mails older than 30 days, old rate-limit rows.
  async scheduled(_e, env) {
    await env.DB.prepare("DELETE FROM messages WHERE received_at < ? AND address NOT IN (SELECT address FROM addresses WHERE premium=1)").bind(now() - 7 * 86400).run();
    await env.DB.prepare("DELETE FROM messages WHERE received_at < ?").bind(now() - 30 * 86400).run();
    await env.DB.prepare("DELETE FROM ratelimit WHERE window < ?").bind(Math.floor(now() / 3600) - 48).run();
  },
};

const CT = { html: "text/html; charset=utf-8", js: "application/javascript; charset=utf-8", css: "text/css; charset=utf-8", xml: "application/xml; charset=utf-8", txt: "text/plain; charset=utf-8", svg: "image/svg+xml", png: "image/png", ico: "image/x-icon", webmanifest: "application/manifest+json" };
function serveStatic(p) {
  if (p === "/" || p === "") p = "/index.html";
  if (!STATIC[p] && STATIC[p + ".html"]) p = p + ".html";
  const body = STATIC[p];
  if (body === undefined) return new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } });
  const ext = p.split(".").pop();
  if (body.startsWith("b64:")) {
    const bin = Uint8Array.from(atob(body.slice(4)), c => c.charCodeAt(0));
    return new Response(bin, { headers: { "content-type": CT[ext] || "application/octet-stream", "cache-control": "public, max-age=86400" } });
  }
  return new Response(body, { headers: { "content-type": CT[ext] || "text/plain", "cache-control": "public, max-age=300" } });
}
