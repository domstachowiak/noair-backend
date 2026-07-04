// POST /api/logout → clears the session cookie
const { json } = require("./_lib/http");
const { clearCookie } = require("./_lib/auth");

exports.handler = async () => json(200, { ok: true }, { "Set-Cookie": clearCookie() });
