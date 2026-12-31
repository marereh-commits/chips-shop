// src/app/api/mpesa/status/route.ts
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const dynamic = "force-dynamic";

// Protect with your staff login: this returns customer payments
export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("checkoutRequestId");

  const [current, paid] = await Promise.all([
    id
      ? supabaseAdmin.from("mpesa_transactions").select("status").eq("checkout_request_id", id).maybeSingle()
      : null,
    supabaseAdmin
      .from("mpesa_transactions")
      .select("*")
      .eq("status", "PAID")
      .order("created_at", { ascending: false })
      .limit(30),
  ]);

  if (current?.error || paid.error)
    return NextResponse.json({ error: "Lookup failed" }, { status: 500 });

  return NextResponse.json({
    status: current?.data?.status ?? "PENDING",
    // A prompt payment can be reported twice (callback and till): show each receipt once
    payments: [
      ...new Map(paid.data.map((t) => [t.receipt_number ?? t.checkout_request_id, t])).values(),
    ].map((t) => ({
      receipt: t.receipt_number ?? t.checkout_request_id,
      amount: t.amount,
      phone: t.phone,
      paid_at: t.created_at,
    })),
  });
}