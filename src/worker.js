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

  if (p === "/api/new" && req.method === "POST") {
    if (await limited(env, "new:" + ip, 20, 3600)) return json({ error: "too_many_addresses" }, 429);
    const body = await req.json().catch(() => ({}));
    const t = token && token.length >= 32 ? token : rand(40);
    const name = body.name ? String(body.name).toLowerCase().trim() : "";
    const r = await createAddress(env, t, name, String(body.domain || "").toLowerCase());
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


// ---------- Admin API (Firebase Google sign-in, one allowed email) ----------
let JWKS = null, JWKS_AT = 0;
const b64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), c => c.charCodeAt(0));
async function verifyFirebase(env, idToken) {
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
  if (!payload.email_verified || String(payload.email).toLowerCase() !== env.ADMIN_EMAIL.toLowerCase()) return null;
  return payload;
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
    const a = (url.searchParams.get("address") || "").toLowerCase();
    await DB.batch([
      DB.prepare("DELETE FROM messages WHERE address=?").bind(a),
      DB.prepare("DELETE FROM addresses WHERE address=?").bind(a),
    ]);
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
    if (url.pathname.startsWith("/api/")) {
      try { return await api(req, env, url); } catch (e) { return json({ error: "server", detail: String(e) }, 500); }
    }
    return env.ASSETS.fetch(req);
  },

  async email(message, env) {
    const to = String(message.to).toLowerCase();
    const known = await env.DB.prepare("SELECT 1 FROM addresses WHERE address=? AND deleted=0").bind(to).first();
    if (!known) { message.setReject("Address not found"); return; }
    const max = parseInt(env.MAX_MAIL_BYTES || "2000000", 10);
    if (message.rawSize > max) { message.setReject("Message too large"); return; }
    const raw = await new Response(message.raw).text();
    const subject = message.headers.get("subject") || "";
    await env.DB.prepare("INSERT INTO messages(id,address,sender,subject,received_at,size,raw) VALUES(?,?,?,?,?,?,?)")
      .bind(crypto.randomUUID(), to, String(message.from), subject.slice(0, 300), now(), message.rawSize, raw).run();
  },

  // Daily cleanup: mails older than 7 days, old rate-limit rows.
  async scheduled(_e, env) {
    await env.DB.prepare("DELETE FROM messages WHERE received_at < ?").bind(now() - 7 * 86400).run();
    await env.DB.prepare("DELETE FROM ratelimit WHERE window < ?").bind(Math.floor(now() / 3600) - 48).run();
  },
};
