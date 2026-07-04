// Small HTTP helpers for Netlify Functions.

function json(statusCode, body, headers = {}) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  };
}

function readJson(event) {
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString() : event.body;
    return JSON.parse(raw || "{}");
  } catch {
    return null;
  }
}

function rawBody(event) {
  return event.isBase64Encoded ? Buffer.from(event.body, "base64").toString() : event.body || "";
}

// CORS for the public storefront endpoint (create-transaction).
// Admin endpoints are same-origin and don't need this.
function corsHeaders(event) {
  const origin = event.headers.origin || event.headers.Origin || "";
  const allowed = (process.env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const ok = allowed.includes(origin);
  return {
    "Access-Control-Allow-Origin": ok ? origin : allowed[0] || "",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}

module.exports = { json, readJson, rawBody, corsHeaders };
