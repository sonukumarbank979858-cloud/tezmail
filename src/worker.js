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
  if (p === "/api/p/check") {   // is a name free? (public, no sign-in needed)
    const doms = domains(env); const dq = String(url.searchParams.get("domain") || "").toLowerCase();
    const dom = doms.includes(dq) ? dq : doms[0];
    const local = String(url.searchParams.get("name") || "").toLowerCase().trim();
    const a = `${local}@${dom}`;
    if (!NAME_RE.test(local)) return json({ address: a, free: false, error: "bad_name" });
    const t = await env.DB.prepare("SELECT 1 FROM addresses WHERE address=?").bind(a).first();
    return json({ address: a, free: !t });
  }
  const who = await verifyUserToken(env, (req.headers.get("authorization") || "").replace(/^Bearer /, "")).catch(() => null);
  if (!who) return json({ error: "login_required" }, 401);
  const email = String(who.email).toLowerCase();   // Google users: email; phone users: "+91XXXXXXXXXX"
  const u = await getUser(env, email);
  const active = (u.premium_until || 0) > now();

  if (p === "/api/p/me") {
    const { results } = await env.DB.prepare("SELECT a.address, a.created_at, a.label, a.paused, (SELECT COUNT(*) FROM messages m WHERE m.address=a.address) msgs, (SELECT COUNT(*) FROM messages m WHERE m.address=a.address AND m.seen=0) unread, (SELECT MAX(received_at) FROM messages m WHERE m.address=a.address) last_at, (SELECT COUNT(*) FROM signups s WHERE s.address=a.address) sites FROM addresses a WHERE a.owner=? AND a.premium=1 AND a.deleted=0 ORDER BY a.created_at").bind(email).all();
    const details = results || [];
    const list = details.map(r => r.address);
    return json({ email, active, premium_until: u.premium_until || 0, lifetime: (u.premium_until || 0) >= LIFETIME, member_since: u.created_at || 0,
      address: list[0] || u.address || null, addresses: list, details, token: active ? (u.token || null) : null });
  }
  // --- Manage one's own Premium addresses ---
  const mine = async (a) => a && await env.DB.prepare("SELECT * FROM addresses WHERE address=? AND owner=? AND premium=1 AND deleted=0").bind(a, email).first();
  if (["/api/p/rename", "/api/p/remove", "/api/p/update", "/api/p/clear", "/api/p/sites"].includes(p)) {
    const b = req.method === "POST" ? await req.json().catch(() => ({})) : { address: url.searchParams.get("address") };
    const a = String(b.address || "").toLowerCase();
    const row = await mine(a);
    if (!row) return json({ error: "not_found" }, 404);
    if (p === "/api/p/sites") {
      const { results } = await env.DB.prepare("SELECT site, first_at, last_at, count FROM signups WHERE address=? ORDER BY last_at DESC LIMIT 100").bind(a).all();
      return json({ sites: results || [] });
    }
    if (req.method !== "POST") return json({ error: "unknown" }, 404);
    if (p === "/api/p/update") {
      const label = b.label === undefined ? row.label : String(b.label || "").trim().slice(0, 40) || null;
      const paused = b.paused === undefined ? (row.paused || 0) : (b.paused ? 1 : 0);
      await env.DB.prepare("UPDATE addresses SET label=?, paused=? WHERE address=?").bind(label, paused, a).run();
      return json({ ok: true });
    }
    if (p === "/api/p/clear") {
      await env.DB.prepare("DELETE FROM messages WHERE address=?").bind(a).run();
      return json({ ok: true });
    }
    if (p === "/api/p/remove") {   // the name is never handed out again
      await env.DB.batch([
        env.DB.prepare("DELETE FROM messages WHERE address=?").bind(a),
        env.DB.prepare("UPDATE addresses SET deleted=1, token='' WHERE address=?").bind(a),
      ]);
      return json({ ok: true });
    }
    if (p === "/api/p/rename") {   // new name keeps the mail, label and settings; the old name is retired
      if (!active) return json({ error: "not_premium" }, 403);
      if (await limited(env, "claim:" + email, 50, 86400)) return json({ error: "too_many" }, 429);
      const local = String(b.name || "").toLowerCase().trim();
      const doms = domains(env); const dom = doms.includes(String(b.domain || "").toLowerCase()) ? String(b.domain).toLowerCase() : a.split("@")[1];
      if (!NAME_RE.test(local)) return json({ error: "bad_name" }, 400);
      const na = `${local}@${dom}`;
      if (na === a) return json({ address: a });
      if (await env.DB.prepare("SELECT 1 FROM addresses WHERE address=?").bind(na).first()) return json({ error: "taken" }, 400);
      await env.DB.batch([
        env.DB.prepare("INSERT INTO addresses(address,token,created_at,owner,premium,label,paused) VALUES(?,?,?,?,1,?,?)").bind(na, row.token, now(), email, row.label || null, row.paused || 0),
        env.DB.prepare("UPDATE messages SET address=? WHERE address=?").bind(na, a),
        env.DB.prepare("UPDATE addresses SET deleted=1, token='' WHERE address=?").bind(a),
        env.DB.prepare("UPDATE users SET address=? WHERE email=? AND address=?").bind(na, email, a),
      ]);
      return json({ address: na });
    }
  }
  if (p === "/api/p/claim" && req.method === "POST") {
    if (!active) return json({ error: "not_premium" }, 403);
    if (await limited(env, "claim:" + email, 50, 86400)) return json({ error: "too_many" }, 429);
    const b = await req.json().catch(() => ({}));
    const local = String(b.name || "").toLowerCase().trim();
    const doms = domains(env); const dom = doms.includes(String(b.domain || "").toLowerCase()) ? String(b.domain).toLowerCase() : doms[0];
    if (!NAME_RE.test(local)) return json({ error: "bad_name" }, 400);
    const address = `${local}@${dom}`;
    if (await env.DB.prepare("SELECT 1 FROM addresses WHERE address=?").bind(address).first()) return json({ error: "taken" }, 400);
    const tok = u.token || rand(40);   // one inbox token for all of a user's Premium addresses
    await env.DB.batch([
      env.DB.prepare("INSERT INTO addresses(address,token,created_at,owner,premium) VALUES(?,?,?,?,1)").bind(address, tok, now(), email),
      env.DB.prepare("UPDATE users SET address=IFNULL(address,?), token=? WHERE email=?").bind(address, tok, email),
    ]);
    return json({ address, token: tok });
  }
  if (p === "/api/p/rzp/order" && req.method === "POST") {
    if (!env.RAZORPAY_KEY_ID) return json({ error: "payments_off" }, 503);
    const pr = priceFor(env, country);
    const cur = pr.provider === "razorpay" ? pr.currency : "INR";
    const amt = Math.round((cur === "INR" ? parseInt(env.PRICE_INR || "49", 10) : pr.amount) * 100);
    const r = await fetch("https://api.razorpay.com/v1/orders", { method: "POST",
      headers: { "content-type": "application/json", authorization: "Basic " + btoa(env.RAZORPAY_KEY_ID + ":" + env.RAZORPAY_KEY_SECRET) },
      body: JSON.stringify({ amount: amt, currency: cur, receipt: "tz" + rand(10), notes: { email } }) });
    const o = await r.json();
    if (!o.id) { console.log("rzp order fail", JSON.stringify(o)); return json({ error: "gateway", detail: (o.error && o.error.description) || "" }, 502); }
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
  if (Date.now() - JWKS_AT > 3600e3 || !JWKS || (!JWKS.find(k => k.kid === header.kid) && Date.now() - JWKS_AT > 60e3)) {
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
  if (allowPassword === "phone") return payload.phone_number && payload.firebase && payload.firebase.sign_in_provider === "phone" ? payload : null;
  if (!payload.email || (!payload.email_verified && !pw)) return null;
  return payload;
}
// Site users: Google (verified email) or phone OTP. Phone users are keyed by their number.
async function verifyUserToken(env, idToken) {
  const u = await verifyIdToken(env, idToken, false).catch(() => null);
  if (u) return u;
  const [, p] = (idToken || "").split(".");
  if (!p) return null;
  const pl = JSON.parse(new TextDecoder().decode(b64u(p)));
  if (!pl.phone_number || !pl.firebase || pl.firebase.sign_in_provider !== "phone") return null;
  const v = await verifyIdToken(env, idToken, "phone").catch(() => null);
  return v ? { ...v, email: v.phone_number } : null;
}
async function verifyFirebase(env, idToken) {
  const u = await verifyIdToken(env, idToken, false).catch(() => null);   // admin must have a verified email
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

// --- Which website sent a mail (from the sender's domain) ---
const MULTI_TLD = new Set(["co.in","co.uk","com.au","co.jp","com.br","org.in","net.in","gov.in","ac.in","co.za","com.sg","com.mx"]);
function siteOf(sender) {
  let d = ((String(sender || "").match(/@([^>\s]+)/) || [])[1] || "").toLowerCase().replace(/[^a-z0-9.-]/g, "");
  if (!d) return "unknown";
  const parts = d.split(".");
  const last2 = parts.slice(-2).join(".");
  return (MULTI_TLD.has(last2) ? parts.slice(-3) : parts.slice(-2)).join(".");
}
async function noteSignup(env, address, sender, at) {
  await env.DB.prepare("INSERT INTO signups(address,site,first_at,last_at,count) VALUES(?,?,?,?,1) ON CONFLICT(address,site) DO UPDATE SET last_at=MAX(last_at,excluded.last_at), first_at=MIN(first_at,excluded.first_at), count=count+1")
    .bind(address, siteOf(sender), at, at).run();
}
async function kvGet(env, k) { const r = await env.DB.prepare("SELECT v, at FROM kv WHERE k=?").bind(k).first(); return r || null; }
async function kvSet(env, k, v) { await env.DB.prepare("INSERT INTO kv(k,v,at) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at").bind(k, v, now()).run(); }

// --- Google Search Console (service account) ---
const gB64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const gB64s = s => gB64(new TextEncoder().encode(s));
async function gscToken(env) {
  const c = await kvGet(env, "gsc_token");
  if (c && c.at > now() - 3000) return c.v;
  const kr = await kvGet(env, "gsc_key");
  if (!kr) return null;
  const key = JSON.parse(kr.v);
  const pem = key.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), ch => ch.charCodeAt(0));
  const ck = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const t = now();
  const unsigned = gB64s(JSON.stringify({ alg: "RS256", typ: "JWT" })) + "." + gB64s(JSON.stringify({
    iss: key.client_email, scope: "https://www.googleapis.com/auth/webmasters.readonly",
    aud: "https://oauth2.googleapis.com/token", iat: t, exp: t + 3600 }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", ck, new TextEncoder().encode(unsigned));
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=" + unsigned + "." + gB64(sig) }).then(x => x.json());
  if (!r.access_token) throw new Error("gsc_auth: " + (r.error_description || r.error || "failed"));
  await kvSet(env, "gsc_token", r.access_token);
  return r.access_token;
}
async function gscReport(env, days, force) {
  const ck = "gsc_report_" + days;
  const c = await kvGet(env, ck);
  if (c && !force && c.at > now() - 6 * 3600) return JSON.parse(c.v);
  const kr = await kvGet(env, "gsc_key");
  if (!kr) return { setup: false, email: null };
  const tok = await gscToken(env);
  const H = { authorization: "Bearer " + tok, "content-type": "application/json" };
  const sites = await fetch("https://www.googleapis.com/webmasters/v3/sites", { headers: H }).then(x => x.json());
  const list = (sites.siteEntry || []).map(x => x.siteUrl);
  const prop = list.find(u => u === "sc-domain:tezmail.xyz") || list.find(u => u.includes("tezmail.xyz"));
  if (!prop) return { setup: true, no_access: true, email: JSON.parse(kr.v).client_email };
  const end = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const start = new Date(Date.now() - (days + 1) * 86400000).toISOString().slice(0, 10);
  const q = (body) => fetch(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(prop)}/searchAnalytics/query`,
    { method: "POST", headers: H, body: JSON.stringify({ startDate: start, endDate: end, dataState: "all", ...body }) }).then(x => x.json()).then(x => x.rows || []);
  const [tot, byDate, queries, pages, countries, devices] = await Promise.all([
    q({}), q({ dimensions: ["date"] }), q({ dimensions: ["query"], rowLimit: 50 }), q({ dimensions: ["page"], rowLimit: 25 }),
    q({ dimensions: ["country"], rowLimit: 10 }), q({ dimensions: ["device"] }),
  ]);
  const out = { setup: true, property: prop, start, end, totals: tot[0] || { clicks: 0, impressions: 0, ctr: 0, position: 0 },
    byDate, queries, pages, countries, devices, fetched_at: now() };
  await kvSet(env, ck, JSON.stringify(out));
  return out;
}

async function adminApi(req, env, url) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  const tok = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
  const user = await verifyFirebase(env, tok);
  if (!user) return json({ error: "forbidden" }, 403);
  const p = url.pathname, DB = env.DB, day = now() - 86400;
  const PG = 50, page = Math.max(0, parseInt(url.searchParams.get("page") || "0", 10) || 0), off = page * PG;
  const q = (url.searchParams.get("q") || "").toLowerCase().trim(), like = "%" + q + "%";
  const pageOut = (rows) => ({ rows: rows.slice(0, PG), more: rows.length > PG, page });
  if (p === "/admin/stats") {
    const one = (sql, ...b) => DB.prepare(sql).bind(...b).first().then(r => r ? r.c : 0);
    const [addresses, addresses_24h, deleted, messages, messages_24h, reports, premium, signups, signups_24h, sites] = await Promise.all([
      one("SELECT COUNT(*) c FROM addresses WHERE deleted=0"), one("SELECT COUNT(*) c FROM addresses WHERE created_at>?", day),
      one("SELECT COUNT(*) c FROM addresses WHERE deleted=1"), one("SELECT COUNT(*) c FROM messages"),
      one("SELECT COUNT(*) c FROM messages WHERE received_at>?", day), one("SELECT COUNT(*) c FROM reports"),
      one("SELECT COUNT(*) c FROM users WHERE premium_until>?", now()), one("SELECT COUNT(*) c FROM signups"),
      one("SELECT COUNT(*) c FROM signups WHERE first_at>?", day), one("SELECT COUNT(DISTINCT site) c FROM signups"),
    ]);
    return json({ addresses, addresses_24h, deleted, messages, messages_24h, reports, premium, signups, signups_24h, sites, domains: domains(env) });
  }
  if (p === "/admin/home") {
    const [recent, top, latest] = await Promise.all([
      DB.prepare("SELECT id,address,sender,subject,received_at FROM messages ORDER BY received_at DESC LIMIT 8").all(),
      DB.prepare("SELECT site, COUNT(*) addrs FROM signups WHERE last_at>? GROUP BY site ORDER BY addrs DESC LIMIT 8").bind(now() - 30 * 86400).all(),
      DB.prepare("SELECT address, site, first_at FROM signups ORDER BY first_at DESC LIMIT 6").all(),
    ]);
    return json({ recent: recent.results, top: top.results, latest: latest.results });
  }
  if (p === "/admin/sites") {
    const { results } = await DB.prepare("SELECT site, COUNT(*) addrs, SUM(count) mails, MAX(last_at) last FROM signups WHERE site LIKE ? GROUP BY site ORDER BY addrs DESC, last DESC LIMIT ? OFFSET ?").bind(like, PG + 1, off).all();
    return json(pageOut(results));
  }
  if (p === "/admin/signups") {
    const site = (url.searchParams.get("site") || "").toLowerCase();
    const st = site
      ? DB.prepare("SELECT * FROM signups WHERE site=? AND address LIKE ? ORDER BY last_at DESC LIMIT ? OFFSET ?").bind(site, like, PG + 1, off)
      : DB.prepare("SELECT * FROM signups WHERE address LIKE ? OR site LIKE ? ORDER BY last_at DESC LIMIT ? OFFSET ?").bind(like, like, PG + 1, off);
    return json(pageOut((await st.all()).results));
  }
  if (p === "/admin/backfill" && req.method === "POST") {
    const { results } = await DB.prepare("SELECT address, sender, received_at FROM messages").all();
    for (let i = 0; i < results.length; i += 50)
      await DB.batch(results.slice(i, i + 50).map(m => DB.prepare("INSERT INTO signups(address,site,first_at,last_at,count) VALUES(?,?,?,?,1) ON CONFLICT(address,site) DO UPDATE SET last_at=MAX(last_at,excluded.last_at), first_at=MIN(first_at,excluded.first_at), count=count+1").bind(m.address, siteOf(m.sender), m.received_at, m.received_at)));
    return json({ ok: true, n: results.length });
  }
  if (p === "/admin/addresses") {
    const { results } = await DB.prepare("SELECT a.address, a.created_at, a.deleted, a.premium, (SELECT COUNT(*) FROM messages m WHERE m.address=a.address) msgs, (SELECT COUNT(*) FROM signups s WHERE s.address=a.address) sites FROM addresses a WHERE a.address LIKE ? ORDER BY a.created_at DESC LIMIT ? OFFSET ?").bind(like, PG + 1, off).all();
    return json(pageOut(results));
  }
  if (p === "/admin/messages") {
    const addr = (url.searchParams.get("address") || "").toLowerCase();
    const st = addr
      ? DB.prepare("SELECT id,address,sender,subject,received_at,size,seen FROM messages WHERE address=? ORDER BY received_at DESC LIMIT ? OFFSET ?").bind(addr, PG + 1, off)
      : q ? DB.prepare("SELECT id,address,sender,subject,received_at,size,seen FROM messages WHERE address LIKE ? OR LOWER(sender) LIKE ? OR LOWER(subject) LIKE ? ORDER BY received_at DESC LIMIT ? OFFSET ?").bind(like, like, like, PG + 1, off)
      : DB.prepare("SELECT id,address,sender,subject,received_at,size,seen FROM messages ORDER BY received_at DESC LIMIT ? OFFSET ?").bind(PG + 1, off);
    return json(pageOut((await st.all()).results));
  }
  if (p === "/admin/gsc") {
    const days = [7, 28, 90].includes(+url.searchParams.get("days")) ? +url.searchParams.get("days") : 28;
    try { return json(await gscReport(env, days, url.searchParams.get("force") === "1")); }
    catch (e) { return json({ setup: true, error: String(e.message || e) }); }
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
    const { results } = await DB.prepare("SELECT u.email, u.premium_until, u.granted_by, u.created_at, (SELECT COUNT(*) FROM addresses a WHERE a.owner=u.email AND a.premium=1 AND a.deleted=0) n, (SELECT GROUP_CONCAT(address, ', ') FROM (SELECT address FROM addresses a WHERE a.owner=u.email AND a.premium=1 AND a.deleted=0 LIMIT 3)) addrs FROM users u WHERE u.email LIKE ? OR EXISTS(SELECT 1 FROM addresses a WHERE a.owner=u.email AND a.address LIKE ?) ORDER BY u.premium_until DESC, u.created_at DESC LIMIT ? OFFSET ?").bind(like, like, PG + 1, off).all();
    return json({ ...pageOut(results), now: now() });
  }
  if (p === "/admin/payments") {
    const { results } = await DB.prepare("SELECT * FROM payments WHERE email LIKE ? OR ref LIKE ? ORDER BY created_at DESC LIMIT ? OFFSET ?").bind(like, like, PG + 1, off).all();
    return json(pageOut(results));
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
    const { results } = await DB.prepare("SELECT r.*, m.sender, m.subject FROM reports r LEFT JOIN messages m ON m.id=r.message_id ORDER BY r.created_at DESC LIMIT ? OFFSET ?").bind(PG + 1, off).all();
    return json(pageOut(results));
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
    if (url.pathname === "/setup/gsc-key" && req.method === "POST") {
      if (!env.GSC_SETUP_CODE || url.searchParams.get("code") !== env.GSC_SETUP_CODE) return json({ error: "forbidden" }, 403);
      if (await kvGet(env, "gsc_key")) return json({ error: "already_set" }, 409);
      const k = await req.json().catch(() => null);
      if (!k || !k.private_key || !k.client_email) return json({ error: "bad_key" }, 400);
      await kvSet(env, "gsc_key", JSON.stringify({ client_email: k.client_email, private_key: k.private_key }));
      return json({ ok: true, client_email: k.client_email });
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
    const known = await env.DB.prepare("SELECT premium, owner, paused FROM addresses WHERE address=? AND deleted=0").bind(to).first();
    if (!known) { message.setReject("Address not found"); return; }
    if (known.paused) { message.setReject("Address paused by its owner"); return; }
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
    try { await noteSignup(env, to, String(message.from), now()); } catch (e) {}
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
  const CLEAN = /^\/(index|about|privacy|terms|contact|guides|account|claim|addresses|address|guide-[a-z-]+)\.html$/;
  if (CLEAN.test(p)) return new Response(null, { status: 301, headers: { location: "https://tezmail.xyz" + (p === "/index.html" ? "/" : p.slice(0, -5)) } });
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
