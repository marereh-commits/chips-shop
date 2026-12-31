// src/app/api/mpesa/callback/route.ts
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

interface CallbackItem {
  Name: string;
  Value?: string | number;
}

export async function POST(req: Request) {
  const secret = process.env.CALLBACK_SECRET;
  if (!secret || new URL(req.url).searchParams.get("key") !== secret) {
    return new NextResponse(null, { status: 401 });
  }

  try {
    const body = await req.json();
    const stkCallback = body?.Body?.stkCallback;

    if (!stkCallback?.CheckoutRequestID) {
      return NextResponse.json({ ResultCode: 0, ResultDesc: "Ignored" });
    }

    const { CheckoutRequestID, ResultCode, ResultDesc, CallbackMetadata } = stkCallback;
    const isPaid = Number(ResultCode) === 0;
    const items: CallbackItem[] = CallbackMetadata?.Item ?? [];
    const receiptNumber = items.find((i) => i.Name === "MpesaReceiptNumber")?.Value;

    const { error } = await supabaseAdmin
      .from("mpesa_transactions")
      .update({
        status: isPaid ? "PAID" : "FAILED",
        receipt_number: receiptNumber ? String(receiptNumber) : null,
        result_desc: ResultDesc ?? null,
        updated_at: new Date().toISOString(),
      })
      .eq("checkout_request_id", CheckoutRequestID);

    if (error) {
      console.error("Failed to update M-Pesa transaction on callback:", error);
      return new NextResponse(null, { status: 500 });
    }

    return NextResponse.json({ ResultCode: 0, ResultDesc: "Accepted" });
  } catch (err) {
    console.error("M-Pesa callback error:", err);
    return new NextResponse(null, { status: 500 });
  }
}