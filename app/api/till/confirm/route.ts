// app/api/till/confirm/route.ts
// The path avoids "mpesa": Safaricom rejects C2B URLs containing it
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export async function POST(req: Request) {
  const secret = process.env.CALLBACK_SECRET;
  if (!secret || new URL(req.url).searchParams.get("key") !== secret) {
    return new NextResponse(null, { status: 401 });
  }

  const p = await req.json();
  if (!p?.TransID) return NextResponse.json({ ResultCode: 0, ResultDesc: "Ignored" });

  const { error } = await supabaseAdmin.from("mpesa_transactions").upsert(
    {
      checkout_request_id: p.TransID, // till payments have no prompt ID
      receipt_number: p.TransID,
      amount: Math.round(Number(p.TransAmount)),
      status: "PAID",
      result_desc: "Paid to till",
    },
    { onConflict: "checkout_request_id", ignoreDuplicates: true }
  );

  if (error) {
    console.error("Failed to record till payment:", error);
    return new NextResponse(null, { status: 500 });
  }
  return NextResponse.json({ ResultCode: 0, ResultDesc: "Accepted" });
}