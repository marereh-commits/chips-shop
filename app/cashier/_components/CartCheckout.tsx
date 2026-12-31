"use client";

import { Dispatch, SetStateAction, useEffect, useRef, useState } from "react";
import type { CartItem } from "../page";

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

// Set NEXT_PUBLIC_STK_ENABLED=true once Daraja is set up
const STK = process.env.NEXT_PUBLIC_STK_ENABLED === "true";

const sum = (items: CartItem[]) => items.reduce((s, i) => s + i.price * i.quantity, 0);

export default function CartCheckout({ cart, onOrderComplete }: CartCheckoutProps) {
  const [method, setMethod] = useState<"Cash" | "M-Pesa">("M-Pesa");
  const [phone, setPhone] = useState("");
  const [loading, setLoading] = useState(false);
  const [waiting, setWaiting] = useState<Bill | null>(null); // waiting for PIN
  const [unsaved, setUnsaved] = useState<Bill | null>(null); // paid, not yet in kitchen
  const [message, setMessage] = useState("");
  const [payments, setPayments] = useState<Payment[]>([]);
  const handled = useRef<string | null>(null);
  const total = sum(cart);
  const due = unsaved?.total ?? waiting?.total ?? total;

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
        body: JSON.stringify({ items, total_amount: sum(items), payment_method, table_number: null, checkoutRequestId }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || "Failed to process order.");
      }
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

  const handleClick = () => {
    if (unsaved) return saveOrder(unsaved.items, "M-Pesa", unsaved.id);
    if (method === "Cash" || !STK) return saveOrder(cart, method);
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
    ? `Complete Order (KES ${total})`
    : !STK
    ? `Till payment confirmed, complete (KES ${total})`
    : `Send PIN prompt (KES ${total})`;

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 min-h-0 overflow-y-auto p-4">
        <h2 className="text-xl font-bold border-b pb-3 mb-3">Current Bill</h2>
        {cart.length === 0 && <p className="text-gray-400 text-center py-6">No items selected</p>}
        {cart.map((item) => (
          <div key={item.id} className="flex justify-between text-sm py-1">
            <span>{item.name} x {item.quantity}</span>
            <span className="font-bold">KES {item.price * item.quantity}</span>
          </div>
        ))}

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
        {waiting && (
          <button onClick={() => setWaiting(null)} className="w-full text-sm underline mt-2">
            Stop waiting
          </button>
        )}
        {message && <p role="status" className="text-sm mt-2">{message}</p>}
      </div>

      <div className="h-2/5 overflow-y-auto border-t-4 border-gray-200 p-4">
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
    </div>
  );
}