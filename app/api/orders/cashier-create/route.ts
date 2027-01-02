// src/app/api/orders/cashier-create/route.ts
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

const fail = (error: string, status: number) =>
  NextResponse.json({ success: false, error }, { status });

export async function POST(request: Request) {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !serviceKey) return fail("Server is not configured", 500);

    // Created per request, so a missing key can't break the build
    const supabaseAdmin = createClient(url, serviceKey);

    const { items, payment_method, table_number, checkoutRequestId, manual_till } =
      await request.json();
    if (!Array.isArray(items) || items.length === 0) return fail("No items in order", 400);

    const total = items.reduce((s: number, i: any) => s + i.price * i.quantity, 0);
    const table =
      typeof table_number === "string" && /^\d{1,3}$/.test(table_number) ? table_number : null;

    // The cashier checked the till themselves, so there is no PIN prompt to verify
    const manual = payment_method === "M-Pesa" && manual_till === true;

    // With the PIN prompt on, each confirmed payment can be used for one order only
    const verify =
      payment_method === "M-Pesa" && !manual && process.env.NEXT_PUBLIC_STK_ENABLED === "true";
    if (verify) {
      if (!checkoutRequestId) return fail("Payment reference missing", 400);
      const { data: claimed, error } = await supabaseAdmin
        .from("mpesa_transactions")
        .update({ claimed_at: new Date().toISOString() })
        .eq("checkout_request_id", checkoutRequestId)
        .eq("status", "PAID")
        .gte("amount", total)
        .is("claimed_at", null)
        .select();
      if (error) throw error;
      if (!claimed.length) {
        const { data: used } = await supabaseAdmin
          .from("mpesa_transactions")
          .select("claimed_at")
          .eq("checkout_request_id", checkoutRequestId)
          .maybeSingle();
        // A retry after a lost reply: the order is already in, don't add it twice
        if (used?.claimed_at) return NextResponse.json({ success: true, duplicate: true });
        return fail("Payment not confirmed for this amount", 402);
      }
    }

    // Same format the customer page uses, so the kitchen parser handles both
    const itemsText = items.map((i: any) => `${i.quantity}x ${i.name}`).join(", ");

    const { data: order, error } = await supabaseAdmin
      .from("orders")
      .insert([
        {
          name: table ? `Table ${table}` : "Walk-in",
          phone: "-",
          address: table ? `Table ${table} (Dine-in)` : "Counter (Walk-in)",
          table_number: table,
          items: itemsText,
          totalprice: total,
          status: "Frying",
          payment_method: manual ? "M-Pesa (till)" : payment_method,
          source: "walk-in",
        },
      ])
      .select()
      .single();

    if (error) {
      // Free the payment so the cashier can send the order again
      if (verify)
        await supabaseAdmin
          .from("mpesa_transactions")
          .update({ claimed_at: null })
          .eq("checkout_request_id", checkoutRequestId);
      throw error;
    }

    return NextResponse.json({ success: true, orderId: order.id }, { status: 201 });
  } catch (error: any) {
    console.error("Supabase Cashier Write Error:", error);
    return fail(error.message || "Failed to process cashier order", 500);
  }
}