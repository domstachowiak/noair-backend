// Minimal HMAC-signed token auth (JWT-shaped, zero dependencies).
// Single admin user; password lives in ADMIN_PASSWORD, signing key in JWT_SECRET.
const crypto = require("crypto");

const COOKIE = "noair_admin";
const MAX_AGE_S = 7 * 24 * 3600; // 7 days

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function sign(data, secret) {
  return b64url(crypto.createHmac("sha256", secret).update(data).digest());
}

function issueToken() {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET not set");
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const now = Math.floor(Date.now() / 1000);
  const payload = b64url(JSON.stringify({ sub: "admin", iat: now, exp: now + MAX_AGE_S }));
  return `${header}.${payload}.${sign(`${header}.${payload}`, secret)}`;
}

function verifyToken(token) {
  const secret = process.env.JWT_SECRET;
  if (!secret || !token) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const expected = sign(`${parts[0]}.${parts[1]}`, secret);
  const a = Buffer.from(parts[2]);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64").toString());
    return payload.sub === "admin" && payload.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

function checkPassword(candidate) {
  const real = process.env.ADMIN_PASSWORD;
  if (!real || typeof candidate !== "string") return false;
  // hash both sides so timingSafeEqual gets equal lengths
  const a = crypto.createHash("sha256").update(candidate).digest();
  const b = crypto.createHash("sha256").update(real).digest();
  return crypto.timingSafeEqual(a, b);
}

function parseCookies(event) {
  const raw = event.headers.cookie || event.headers.Cookie || "";
  const out = {};
  raw.split(";").forEach((p) => {
    const i = p.indexOf("=");
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

// Returns true if the request carries a valid admin session (cookie or Bearer).
function isAuthed(event) {
  const bearer = (event.headers.authorization || "").replace(/^Bearer\s+/i, "");
  return verifyToken(parseCookies(event)[COOKIE] || bearer);
}

function sessionCookie(token) {
  return `${COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${MAX_AGE_S}`;
}
function clearCookie() {
  return `${COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

module.exports = { issueToken, isAuthed, checkPassword, sessionCookie, clearCookie };
