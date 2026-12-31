const e = process.env;
const base = e.MPESA_ENV === "production" ? "https://api.safaricom.co.ke" : "https://sandbox.safaricom.co.ke";
const auth = Buffer.from(`${e.MPESA_CONSUMER_KEY}:${e.MPESA_CONSUMER_SECRET}`).toString("base64");

const tokenRes = await fetch(`${base}/oauth/v1/generate?grant_type=client_credentials`, {
  headers: { Authorization: `Basic ${auth}` },
});
if (!tokenRes.ok) throw new Error("Login failed: check the consumer key and secret");
const { access_token } = await tokenRes.json();

const url = `${new URL(e.MPESA_CALLBACK_URL).origin}/api/till/confirm?key=${e.CALLBACK_SECRET}`;
const res = await fetch(`${base}/mpesa/c2b/v2/registerurl`, {
  method: "POST",
  headers: { Authorization: `Bearer ${access_token}`, "Content-Type": "application/json" },
  body: JSON.stringify({
    ShortCode: e.MPESA_STORE_NUMBER,
    ResponseType: "Completed",
    ConfirmationURL: url,
    ValidationURL: url,
  }),
});
console.log(res.status, await res.json());
