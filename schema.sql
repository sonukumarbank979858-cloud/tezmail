CREATE TABLE IF NOT EXISTS addresses (
  address TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  owner TEXT,                       -- Google email of the Premium owner (NULL for free addresses)
  premium INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_addr_token ON addresses(token);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  address TEXT NOT NULL,
  sender TEXT,
  subject TEXT,
  received_at INTEGER NOT NULL,
  size INTEGER,
  raw TEXT NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_msg_addr ON messages(address, received_at);
CREATE TABLE IF NOT EXISTS ratelimit (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  address TEXT, message_id TEXT, reason TEXT, created_at INTEGER
);
CREATE TABLE IF NOT EXISTS users (
  email TEXT PRIMARY KEY,           -- Google account email (lowercase)
  premium_until INTEGER NOT NULL DEFAULT 0,
  address TEXT,                     -- the one Premium address of this user
  token TEXT,                       -- inbox token for that address
  granted_by TEXT,                  -- 'admin' when given free from the admin panel
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS payments (
  ref TEXT PRIMARY KEY,             -- provider order/payment id
  email TEXT NOT NULL,
  provider TEXT NOT NULL,           -- razorpay | lemonsqueezy | admin
  amount INTEGER,                   -- smallest unit (paise / cents)
  currency TEXT,
  status TEXT NOT NULL,             -- created | paid
  days INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pay_email ON payments(email);
