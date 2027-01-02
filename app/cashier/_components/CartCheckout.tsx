"use client";

import { Dispatch, SetStateAction, useEffect, useRef, useState } from "react";
import type { CartItem } from "../page";
import Receipt, { type ReceiptData } from "./Receipt";

interface CartCheckoutProps {
  cart: CartItem[];
  setCart: Dispatch<SetStateAction<CartItem[]>>;
  onOrderComplete: () => void;
}

interface Payment {
  receipt: string;
  amount: number;
  phone: string | null;
  paid_at: string;
}

// The bill as it was when the prompt was sent, so later taps don't change a paid order
interface Bill {
  id: string;
  items: CartItem[];
  total: number;
}

// Set NEXT_PUBLIC_STK_ENABLED=true once the M-Pesa connection is set up
const STK = process.env.NEXT_PUBLIC_STK_ENABLED === "true";

const sum = (items: CartItem[]) => items.reduce((s, i) => s + i.price * i.quantity, 0);

export default function CartCheckout({ cart, setCart, onOrderComplete }: CartCheckoutProps) {
  const [method, setMethod] = useState<"Cash" | "M-Pesa">("M-Pesa");
  const [phone, setPhone] = useState("");
  const [loading, setLoading] = useState(false);
  const [waiting, setWaiting] = useState<Bill | null>(null); // waiting for PIN
  const [unsaved, setUnsaved] = useState<Bill | null>(null); // paid, not yet in kitchen
  const [message, setMessage] = useState("");
  const [payments, setPayments] = useState<Payment[]>([]);
  const [receipt, setReceipt] = useState<ReceiptData | null>(null);
  const [confirmItems, setConfirmItems] = useState<CartItem[] | null>(null); // till payment to check
  const handled = useRef<string | null>(null);
  const printNext = useRef(false);
  const total = sum(cart);
  const due = unsaved?.total ?? waiting?.total ?? total;

  // Takes one off a meal, or removes the whole line
  const removeItem = (id: string, all = false) =>
    setCart((prev) =>
      prev
        .map((i) => (i.id === id ? { ...i, quantity: all ? 0 : i.quantity - 1 } : i))
        .filter((i) => i.quantity > 0)
    );

  const saveOrder = async (
    items: CartItem[],
    payment_method: "Cash" | "M-Pesa",
    checkoutRequestId?: string
  ) => {
    setLoading(true);
    try {
      const res = await fetch("/api/orders/cashier-create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items, total_amount: sum(items), payment_method, table_number: null, checkoutRequestId, manual_till: payment_method === "M-Pesa" && !checkoutRequestId }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || "Failed to process order.");
      }
      printNext.current = true; // print every paid order
      setReceipt({
        billNo: Date.now().toString().slice(-6),
        date: new Date(),
        items: items.map((i) => ({ name: i.name, qty: i.quantity, price: i.price })),
        payment:
          payment_method === "Cash"
            ? "Paid in cash"
            : checkoutRequestId
            ? "Paid by M-Pesa"
            : "Paid by M-Pesa (till)",
      });
      setUnsaved(null);
      setPhone("");
      setMessage("Order sent.");
      onOrderComplete();
      return true;
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Network error.");
      return false;
    } finally {
      setLoading(false);
    }
  };

  // Opens the print dialog once the confirmed receipt is on screen
  useEffect(() => {
    if (receipt && cart.length === 0 && printNext.current) {
      printNext.current = false;
      window.print();
    }
  }, [receipt, cart]);

  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const res = await fetch(`/api/mpesa/status${waiting ? `?checkoutRequestId=${waiting.id}` : ""}`);
        if (!res.ok) return;
        const data = await res.json();
        if (stopped) return;
        setPayments(data.payments);
        if (!waiting || handled.current === waiting.id) return;
        if (data.status === "PAID") {
          handled.current = waiting.id;
          setConfirmItems(null);
          setUnsaved(waiting);
          setWaiting(null);
          await saveOrder(waiting.items, "M-Pesa", waiting.id);
        } else if (data.status === "FAILED") {
          setWaiting(null);
          setMessage("Payment not completed. Send the prompt again.");
        }
      } catch {
        // the next check retries
      }
    };
    load();
    const timer = setInterval(load, 4000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);

  const sendPrompt = async () => {
    setLoading(true);
    setMessage("");
    try {
      const res = await fetch("/api/mpesa/stk-push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, amount: total, items: cart }),
      });
      const data = await res.json();
      const id = data.checkoutRequestId ?? data.CheckoutRequestID;
      if (!res.ok || !id) setMessage(data.error || "Prompt was not sent.");
      else setWaiting({ id, items: cart, total });
    } catch {
      setMessage("Could not reach the server. Check Paid bills before trying again.");
    }
    setLoading(false);
  };

  const confirmTill = async () => {
    if (!confirmItems) return;
    const items = confirmItems;
    setConfirmItems(null);
    if (await saveOrder(items, "M-Pesa")) setWaiting(null);
  };

  const handleClick = () => {
    if (unsaved) return saveOrder(unsaved.items, "M-Pesa", unsaved.id);
    if (method === "Cash") return saveOrder(cart, method);
    if (!STK) return setConfirmItems(cart);
    return sendPrompt();
  };

  const disabled =
    loading || !!waiting || (!unsaved && (cart.length === 0 || (STK && method === "M-Pesa" && !phone)));
  const label = loading
    ? "Processing..."
    : waiting
    ? "Waiting for customer's PIN..."
    : unsaved
    ? "Paid. Send order again"
    : method === "Cash"
    ? `Confirm cash received (KES ${total})`
    : !STK
    ? `Till payment confirmed, complete (KES ${total})`
    : `Send PIN prompt (KES ${total})`;

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="h-1/5 shrink-0 overflow-y-auto overscroll-contain border-b-4 border-gray-200 p-4">
        <h2 className="text-lg font-bold mb-2">Paid Bills</h2>
        {payments.length === 0 && <p className="text-gray-400 text-sm">No payments yet.</p>}
        {payments.map((p) => (
          <div key={p.receipt} className="flex justify-between text-sm py-2 border-b border-gray-100">
            <span>
              <strong className="block">{p.phone ?? "M-Pesa"}</strong>
              {p.receipt}, {new Date(p.paid_at).toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit" })}
            </span>
            <span className="font-bold text-green-700">KES {p.amount}</span>
          </div>
        ))}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4">
        <h2 className="text-xl font-bold border-b pb-3 mb-3">Current Bill</h2>
        {cart.length === 0 && <p className="text-gray-400 text-center py-6">No items selected</p>}
        {cart.map((item) => (
          <div key={item.id} className="flex items-center justify-between gap-2 text-sm py-1">
            <span className="flex-1">{item.name} x {item.quantity}</span>
            <span className="font-bold">KES {item.price * item.quantity}</span>
            <button
              type="button"
              aria-label={`Take one ${item.name} off`}
              disabled={loading || !!waiting || !!unsaved}
              onClick={() => removeItem(item.id)}
              className="w-9 h-9 rounded-lg border border-gray-300 font-bold disabled:opacity-40"
            >
              −
            </button>
            <button
              type="button"
              aria-label={`Remove ${item.name}`}
              disabled={loading || !!waiting || !!unsaved}
              onClick={() => removeItem(item.id, true)}
              className="w-9 h-9 rounded-lg border border-red-300 text-red-600 font-bold disabled:opacity-40"
            >
              ✕
            </button>
          </div>
        ))}

        {receipt && cart.length === 0 && <Receipt data={receipt} />}
      </div>

      <div className="shrink-0 border-t border-gray-200 bg-white px-4 pb-4">
        <div className="flex justify-between text-lg font-bold border-t mt-3 py-3">
          <span>{waiting || unsaved ? "Billed:" : "Total:"}</span>
          <span className="text-amber-600">KES {due}</span>
        </div>

        <div className="grid grid-cols-2 gap-2 mb-3">
          {(["Cash", "M-Pesa"] as const).map((m) => (
            <button
              key={m}
              type="button"
              disabled={!!waiting || !!unsaved}
              onClick={() => setMethod(m)}
              className={`py-2 font-bold rounded-lg border text-sm ${
                method === m ? "border-amber-500 bg-amber-50 text-amber-700" : "border-gray-200 text-gray-600"
              }`}
            >
              {m}
            </button>
          ))}
        </div>

        {STK && method === "M-Pesa" && (
          <input
            type="tel"
            placeholder="Customer's M-Pesa number, 07..."
            value={phone}
            disabled={!!waiting || !!unsaved}
            onChange={(e) => setPhone(e.target.value)}
            className="w-full border border-gray-200 rounded-lg px-3 py-2 mb-3 text-sm"
          />
        )}

        <button
          onClick={handleClick}
          disabled={disabled}
          className="w-full bg-green-600 disabled:bg-gray-300 text-white py-3 rounded-xl font-bold"
        >
          {label}
        </button>
        {STK && method === "M-Pesa" && !unsaved && (waiting || cart.length > 0) && (
          <button
            type="button"
            disabled={loading}
            onClick={() => setConfirmItems(waiting?.items ?? cart)}
            className="w-full mt-2 py-3 rounded-xl border border-green-600 text-green-700 font-bold"
          >
            Confirm
          </button>
        )}
        {waiting && (
          <button onClick={() => setWaiting(null)} className="w-full text-sm underline mt-2">
            Stop waiting
          </button>
        )}
        {message && <p role="status" className="text-sm mt-2">{message}</p>}
      </div>

      {confirmItems && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 print:hidden">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-title"
            className="w-full max-w-sm max-h-full overflow-y-auto rounded-2xl bg-white p-6 text-center"
          >
            <h2 id="confirm-title" className="text-xl font-bold">Confirm M-Pesa payment</h2>
            <p className="text-5xl font-bold my-4">KES {sum(confirmItems)}</p>
            {confirmItems.map((i) => (
              <p key={i.id}>{i.quantity} x {i.name}</p>
            ))}
            <p className="my-4">Check the till message first.</p>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                autoFocus
                onClick={() => setConfirmItems(null)}
                className="py-4 rounded-xl border border-gray-300 font-bold"
              >
                Not yet
              </button>
              <button
                type="button"
                onClick={confirmTill}
                className="py-4 rounded-xl bg-green-700 text-white font-bold"
              >
                Money received
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}