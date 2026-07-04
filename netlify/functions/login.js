// POST /api/login  { password } → sets HttpOnly session cookie (7 days)
const { json, readJson } = require("./_lib/http");
const { checkPassword, issueToken, sessionCookie } = require("./_lib/auth");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { ok: false, error: "Method not allowed" });
  const body = readJson(event) || {};
  await sleep(400); // blunt brute-force damper; single-admin scale
  if (!checkPassword(body.password)) return json(401, { ok: false, error: "Wrong password" });
  return json(200, { ok: true }, { "Set-Cookie": sessionCookie(issueToken()) });
};
