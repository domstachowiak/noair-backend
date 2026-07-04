// NMI Payment API client (Direct Post / transact.php).
// Docs: response=1 approved, 2 declined, 3 error. Body is urlencoded key=value pairs.
const NMI_URL = () => process.env.NMI_API_URL || "https://secure.nmi.com/api/transact.php";

async function nmiPost(params) {
  const key = process.env.NMI_SECURITY_KEY;
  if (!key) throw new Error("NMI_SECURITY_KEY not set");
  const body = new URLSearchParams({ security_key: key, ...params });
  const res = await fetch(NMI_URL(), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const text = await res.text();
  const out = {};
  for (const [k, v] of new URLSearchParams(text)) out[k] = v;
  return out; // { response, responsetext, transactionid, authcode, avsresponse, cvvresponse, ... }
}

// Charge a Collect.js payment token. amount is a decimal string like "89.00".
function sale({ paymentToken, amount, currency, orderRef, billing = {} }) {
  return nmiPost({
    type: "sale",
    payment_token: paymentToken,
    amount,
    currency,
    orderid: orderRef,
    ipaddress: billing.ip || "",
    first_name: billing.first_name || "",
    last_name: billing.last_name || "",
    address1: billing.address1 || "",
    address2: billing.address2 || "",
    city: billing.city || "",
    state: billing.state || "",
    zip: billing.zip || "",
    country: billing.country || "",
    email: billing.email || "",
    phone: billing.phone || "",
  });
}

function refund({ transactionId, amount }) {
  return nmiPost({ type: "refund", transactionid: transactionId, amount });
}

// Customer-facing decline copy: pass through NMI's responsetext but strip
// gateway internals (codes, processor jargon) it sometimes appends.
function cleanDecline(responsetext) {
  const t = (responsetext || "").split(" REFID:")[0].trim();
  return t || "Your card was declined. Please try another payment method.";
}

module.exports = { sale, refund, cleanDecline };
