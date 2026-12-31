// src/app/api/mpesa/stk-push/route.ts
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

// Kenyan time as YYYYMMDDHHmmss (Vercel runs on UTC)
function getTimestamp() {
  return new Date(Date.now() + 3 * 3600_000)
    .toISOString()
    .replace(/\D/g, "")
    .slice(0, 14);
}

const fail = (error: string, status: number) =>
  NextResponse.json({ error }, { status });

export async function POST(req: Request) {
  try {
    const { phone, amount, items } = await req.json();

    const normalizedPhone = String(phone ?? "").replace(/\D/g, "").replace(/^0/, "254");
    const numericAmount = Math.round(Number(amount));

    if (!/^254[17]\d{8}$/.test(normalizedPhone) || !(numericAmount >= 1)) {
      return fail("Invalid phone number or amount.", 400);
    }

    const key = process.env.MPESA_CONSUMER_KEY!;
    const secret = process.env.MPESA_CONSUMER_SECRET!;
    const storeNumber = process.env.MPESA_STORE_NUMBER!;
    const tillNumber = process.env.MPESA_TILL_NUMBER!;
    const passkey = process.env.MPESA_PASSKEY!;
    const callbackUrl = process.env.MPESA_CALLBACK_URL!;
    const baseUrl =
      process.env.MPESA_ENV === "production"
        ? "https://api.safaricom.co.ke"
        : "https://sandbox.safaricom.co.ke";

    const auth = Buffer.from(`${key}:${secret}`).toString("base64");
    const tokenRes = await fetch(
      `${baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
      { headers: { Authorization: `Basic ${auth}` }, cache: "no-store" }
    );
    if (!tokenRes.ok) return fail("Failed to authenticate with M-Pesa.", 502);
    const { access_token } = await tokenRes.json();

    const timestamp = getTimestamp();
    const password = Buffer.from(`${storeNumber}${passkey}${timestamp}`).toString("base64");

    const stkRes = await fetch(`${baseUrl}/mpesa/stkpush/v1/processrequest`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${access_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        BusinessShortCode: storeNumber,
        Password: password,
        Timestamp: timestamp,
       TransactionType: process.env.MPESA_ENV === "production" ? "CustomerBuyGoodsOnline" : "CustomerPayBillOnline",
        Amount: numericAmount,
        PartyA: normalizedPhone,
       PartyB: process.env.MPESA_ENV === "production" ? tillNumber : storeNumber,
        PhoneNumber: normalizedPhone,
        CallBackURL: callbackUrl,
        AccountReference: "ChipsShop",
        TransactionDesc: "Food order",
      }),
    });

    const stkData = await stkRes.json();
    if (!stkRes.ok || stkData.ResponseCode !== "0") {
      return fail(
        stkData.errorMessage || stkData.ResponseDescription || "STK Push failed.",
        502
      );
    }

    const { error: dbError } = await supabaseAdmin.from("mpesa_transactions").insert({
      checkout_request_id: stkData.CheckoutRequestID,
      merchant_request_id: stkData.MerchantRequestID,
      phone: normalizedPhone,
      amount: numericAmount,
      status: "PENDING",
      items: items ?? null,
    });

    if (dbError) {
      console.error("Failed to record pending M-Pesa transaction:", dbError);
      return fail("Prompt sent but not recorded. Check the till before retrying.", 500);
    }

    return NextResponse.json({
      CheckoutRequestID: stkData.CheckoutRequestID,
      MerchantRequestID: stkData.MerchantRequestID,
    });
  } catch (err) {
    console.error("STK Push error:", err);
    return fail("Unexpected error initiating M-Pesa prompt.", 500);
  }
}