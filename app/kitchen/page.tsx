"use client";

import React, { useEffect, useState } from "react";
import { supabase } from "../supabase";
import { MENU_ITEMS } from "../menu";

interface Order {
  id: number;
  created_at: string;
  name: string;
  phone: string;
  address: string;
  items: string;
  totalprice: number;
  status: string;
  table_number?: string; // DINE-IN: set when the order came from a table QR code
  rider_id?: string | null; // DELIVERY: rider assigned by the kitchen
  delivery_lat?: number | null; // DELIVERY: exact pin picked by the customer
  delivery_lng?: number | null;
}

interface StockRow {
  item_id: number;
  stock: number;
  max_stock: number;
  threshold: number;
}

interface Rider {
  id: string;
  name: string;
  status: string; // off_duty | available | busy
}

// Default capacity per menu category (used when an item has no stock row yet)
const DEFAULT_MAX: Record<string, number> = { Meals: 50, Sides: 60, Drinks: 120 };
const defaultMaxFor = (category: string) => DEFAULT_MAX[category] ?? 50;

export default function KitchenDashboard() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [completedOrders, setCompletedOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);

  // Stock rows saved in the pantry_stock table
  const [stockRows, setStockRows] = useState<StockRow[]>([]);
  // True when the pantry_stock table can't be read (setup SQL not run yet)
  const [stockSetupNeeded, setStockSetupNeeded] = useState(false);

  // DELIVERY: riders and the rider the kitchen has picked per order
  const [riders, setRiders] = useState<Rider[]>([]);
  const [pickedRider, setPickedRider] = useState<Record<number, string>>({});

  useEffect(() => {
    fetchDashboardData();
    loadRiders();

    // Real-time listener for orders: keeps the queue and the analytics in sync
    const kitchenChannel = supabase
      .channel("kitchen-orders-analytics")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "orders" },
        (payload) => {
          if (payload.eventType === "INSERT") {
            const newOrder = payload.new as Order;
            if (newOrder.status !== "Delivered") {
              setOrders((prev) => [newOrder, ...prev]);
            } else {
              setCompletedOrders((prev) => [newOrder, ...prev]);
            }
            // Stock is deducted automatically in the database at checkout,
            // and the pantry cards update through the stock listener below.
          } else if (payload.eventType === "UPDATE") {
            const updatedOrder = payload.new as Order;
            if (updatedOrder.status === "Delivered") {
              setOrders((prev) => prev.filter((o) => o.id !== updatedOrder.id));
              setCompletedOrders((prev) => {
                if (prev.some((o) => o.id === updatedOrder.id)) return prev;
                return [updatedOrder, ...prev];
              });
            } else {
              setOrders((prev) =>
                prev.map((o) => (o.id === updatedOrder.id ? updatedOrder : o))
              );
            }
          } else if (payload.eventType === "DELETE") {
            setOrders((prev) => prev.filter((o) => o.id !== payload.old.id));
            setCompletedOrders((prev) => prev.filter((o) => o.id !== payload.old.id));
          }
        }
      )
      .subscribe();

    // Real-time listener for stock: updates when an order is placed or someone restocks
    const stockChannel = supabase
      .channel("kitchen-pantry-stock")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "pantry_stock" },
        (payload) => {
          const row = payload.new as StockRow;
          if (!row || row.item_id === undefined) return;
          setStockRows((prev) =>
            prev.some((r) => r.item_id === row.item_id)
              ? prev.map((r) => (r.item_id === row.item_id ? { ...r, ...row } : r))
              : [...prev, row]
          );
        }
      )
      .subscribe();

    // Real-time listener for riders: who is on duty, busy, or off duty
    const ridersChannel = supabase
      .channel("kitchen-riders")
      .on("postgres_changes", { event: "*", schema: "public", table: "riders" }, () =>
        loadRiders()
      )
      .subscribe();

    return () => {
      supabase.removeChannel(kitchenChannel);
      supabase.removeChannel(stockChannel);
      supabase.removeChannel(ridersChannel);
    };
  }, []);

  const fetchDashboardData = async () => {
    try {
      setLoading(true);
      // Fetch active kitchen orders
      const activeRes = await supabase
        .from("orders")
        .select("*")
        .neq("status", "Delivered")
        .order("id", { ascending: false });

      // Fetch delivered orders to aggregate sales analytics
      const completedRes = await supabase
        .from("orders")
        .select("*")
        .eq("status", "Delivered");

      if (activeRes.error) throw activeRes.error;
      if (completedRes.error) throw completedRes.error;

      if (activeRes.data) setOrders(activeRes.data);
      if (completedRes.data) setCompletedOrders(completedRes.data);
    } catch (err: any) {
      console.error("Error fetching kitchen and analytics streams:", {
        message: err?.message,
        code: err?.code,
        details: err?.details,
        hint: err?.hint,
      });
    }

    await loadPantryStock();
    setLoading(false);
  };

  // Loads stock rows, and automatically adds a row for any menu item that doesn't have one,
  // so every item on the menu always appears in the pantry.
  const loadPantryStock = async () => {
    const stockRes = await supabase.from("pantry_stock").select("*").order("item_id");

    if (stockRes.error) {
      console.error("pantry_stock unavailable:", stockRes.error.message);
      setStockSetupNeeded(true);
      return;
    }

    setStockSetupNeeded(false);
    let rows: StockRow[] = stockRes.data ?? [];

    const missing = MENU_ITEMS.filter((m) => !rows.some((r) => r.item_id === m.id)).map((m) => {
      const max = defaultMaxFor(m.category);
      return {
        item_id: m.id,
        name: m.name,
        stock: max,
        max_stock: max,
        threshold: Math.ceil(max * 0.2),
      };
    });

    if (missing.length > 0) {
      const { data: inserted, error: seedError } = await supabase
        .from("pantry_stock")
        .upsert(missing, { onConflict: "item_id", ignoreDuplicates: true })
        .select();

      if (seedError) {
        console.error("Could not add missing menu items to pantry_stock:", seedError.message);
      } else if (inserted) {
        rows = [...rows, ...inserted];
      }
    }

    setStockRows(rows);
  };

  // DELIVERY: load riders so the kitchen can see who is free
  const loadRiders = async () => {
    const { data, error } = await supabase
      .from("riders")
      .select("id, name, status")
      .order("name");
    if (error) {
      console.error("Could not load riders:", error.message);
      return;
    }
    setRiders(data ?? []);
  };

  const availableRiders = riders.filter((r) => r.status === "available");
  const riderName = (id?: string | null) => riders.find((r) => r.id === id)?.name;

  // DELIVERY: assign a rider and move the order to Transit in one step
  const assignRider = async (orderId: number, riderId: string) => {
    const { error } = await supabase.rpc("assign_rider", {
      p_order: orderId,
      p_rider: riderId,
    });
    if (error) {
      alert(error.message);
      loadRiders();
      return;
    }
    setOrders((prev) =>
      prev.map((o) =>
        o.id === orderId ? { ...o, status: "Transit", rider_id: riderId } : o
      )
    );
    setPickedRider((prev) => {
      const next = { ...prev };
      delete next[orderId];
      return next;
    });
  };

  const updateOrderStatus = async (orderId: number, nextStatus: string) => {
    try {
      const { error } = await supabase
        .from("orders")
        .update({ status: nextStatus })
        .eq("id", orderId);

      if (error) throw error;

      // Optimistic layout sync for immediate UI updates
      if (nextStatus === "Delivered") {
        const deliveredOrder = orders.find((o) => o.id === orderId);
        setOrders((prev) => prev.filter((o) => o.id !== orderId));
        if (deliveredOrder) {
          setCompletedOrders((prev) => [{ ...deliveredOrder, status: "Delivered" }, ...prev]);
        }
      } else {
        setOrders((prev) =>
          prev.map((o) => (o.id === orderId ? { ...o, status: nextStatus } : o))
        );
      }
    } catch (err) {
      console.error("Failed to update status column:", err);
      alert("Error reaching database server. Check network connection.");
    }
  };

  // Helper parser: extracts item names and quantities from the order text
  // Expects formats like "2x Plain Chips (Regular), 1x Soda 500ml"
  const parseItemQuantities = (itemsString: string): Record<string, number> => {
    const counts: Record<string, number> = {};
    if (!itemsString) return counts;

    const lines = itemsString.split(/\n|,\s*/);
    lines.forEach((line) => {
      const match = line.match(/(\d+)\s*[xX]\s*(.+)/);
      if (match) {
        const qty = parseInt(match[1], 10);
        const name = match[2].trim();
        counts[name] = (counts[name] || 0) + qty;
      } else if (line.trim()) {
        const name = line.trim();
        counts[name] = (counts[name] || 0) + 1;
      }
    });
    return counts;
  };

  // --- Pantry: ALWAYS the full menu, merged with whatever is saved in the database ---
  const pantry = MENU_ITEMS.map((m) => {
    const row = stockRows.find((r) => r.item_id === m.id);
    const max = row?.max_stock ?? defaultMaxFor(m.category);
    return {
      item_id: m.id,
      name: m.name,
      category: m.category,
      stock: row?.stock ?? max,
      max_stock: max,
      threshold: row?.threshold ?? Math.ceil(max * 0.2),
    };
  });

  const soldOutCount = pantry.filter((p) => p.stock === 0).length;
  const lowCount = pantry.filter((p) => p.stock > 0 && p.stock <= p.threshold).length;
  const needsRestockCount = pantry.filter((p) => p.stock < p.max_stock).length;

  const applyRestockLocally = (ids: number[]) => {
    setStockRows((prev) => {
      const next = [...prev];
      ids.forEach((id) => {
        const p = pantry.find((x) => x.item_id === id);
        if (!p) return;
        const i = next.findIndex((r) => r.item_id === id);
        const updated = { item_id: id, stock: p.max_stock, max_stock: p.max_stock, threshold: p.threshold };
        if (i >= 0) next[i] = { ...next[i], ...updated };
        else next.push(updated);
      });
      return next;
    });
  };

  // Restock one item back to max capacity (creates the row if it doesn't exist yet)
  const handleRestock = async (itemId: number) => {
    const p = pantry.find((x) => x.item_id === itemId);
    if (!p) return;

    const { error } = await supabase.from("pantry_stock").upsert(
      {
        item_id: p.item_id,
        name: p.name,
        stock: p.max_stock,
        max_stock: p.max_stock,
        threshold: p.threshold,
      },
      { onConflict: "item_id" }
    );

    if (error) {
      console.error("Restock failed:", error);
      alert("Could not restock. Make sure the pantry setup SQL has been run in Supabase.");
      return;
    }
    applyRestockLocally([itemId]);
  };

  // Restock every item that isn't full in one go
  const handleRestockAll = async () => {
    const toFill = pantry.filter((p) => p.stock < p.max_stock);
    if (toFill.length === 0) return;

    const { error } = await supabase.from("pantry_stock").upsert(
      toFill.map((p) => ({
        item_id: p.item_id,
        name: p.name,
        stock: p.max_stock,
        max_stock: p.max_stock,
        threshold: p.threshold,
      })),
      { onConflict: "item_id" }
    );

    if (error) {
      console.error("Restock all failed:", error);
      alert("Could not restock. Make sure the pantry setup SQL has been run in Supabase.");
      return;
    }
    applyRestockLocally(toFill.map((p) => p.item_id));
  };

  // --- Analytics Aggregators ---
  const totalRevenue = completedOrders.reduce((sum, o) => sum + (o.totalprice || 0), 0);

  const salesByName: Record<string, number> = {};
  completedOrders.forEach((o) => {
    Object.entries(parseItemQuantities(o.items)).forEach(([name, qty]) => {
      salesByName[name] = (salesByName[name] || 0) + qty;
    });
  });
  const bestSellers = Object.entries(salesByName)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);

  if (loading) {
    return (
      <div className="min-h-screen bg-stone-950 text-stone-400 flex flex-col items-center justify-center font-sans gap-2">
        <div className="w-8 h-8 border-4 border-amber-500 border-t-transparent rounded-full animate-spin" />
        <p className="text-xs font-bold tracking-wider uppercase">Loading Kitchen Pipeline...</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-stone-950 text-stone-100 p-6 font-sans">

      {/* HEADER STATION */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center border-b border-stone-800 pb-5 mb-8 gap-4">
        <div>
          <h1 className="text-2xl font-black tracking-tight text-white flex items-center gap-2">
             Kitchen Order & Control Station{" "}
            <span className="text-xs bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 px-2.5 py-0.5 rounded-full font-bold animate-pulse">
              Analytics Engine Active
            </span>
          </h1>
          <p className="text-stone-500 text-xs mt-1">
            Frying operations, dynamic component stock parsing, and revenue generation tracking.
          </p>
        </div>
        <div className="flex gap-6 text-left md:text-right">
          <div>
            <span className="text-3xl font-black text-amber-400">{orders.length}</span>
            <p className="text-[10px] text-stone-500 font-bold uppercase tracking-wider">Active Batches</p>
          </div>
          <div className="border-l border-stone-800 pl-6">
            <span className="text-3xl font-black text-emerald-400">Ksh {totalRevenue.toLocaleString()}</span>
            <p className="text-[10px] text-stone-500 font-bold uppercase tracking-wider">Gross Sales (Delivered)</p>
          </div>
        </div>
      </div>

      {/* Setup notice (only shows if the stock table isn't in Supabase yet) */}
      {stockSetupNeeded && (
        <div className="mb-6 bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs rounded-2xl px-5 py-3 leading-relaxed">
          <b>Stock tracking isn't set up yet.</b> Run the <code>pantry_setup.sql</code> file once in
          Supabase (SQL Editor). Until then the numbers below are just defaults and won't be saved or
          reduced by orders.
        </div>
      )}

      {/* ANALYTICS & INVENTORY CONTROL PANEL */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-8">

        {/* Realtime Stock Level Components */}
        <div className="lg:col-span-2 bg-stone-900 border border-stone-800/80 rounded-[2rem] p-6 shadow-xl">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-sm font-black text-stone-300 uppercase tracking-wider flex items-center gap-2">
                 Current Stock Levels
              </h2>
              <p className="text-[11px] text-stone-500 mt-1">
                {MENU_ITEMS.length} menu items ·{" "}
                <span className={lowCount > 0 ? "text-rose-400 font-bold" : ""}>{lowCount} low</span> ·{" "}
                <span className={soldOutCount > 0 ? "text-rose-300 font-bold" : ""}>{soldOutCount} sold out</span>
                {" "}· stock drops automatically when customers order
              </p>
            </div>
            <button
              onClick={handleRestockAll}
              disabled={needsRestockCount === 0}
              className="text-[11px] font-bold px-3.5 py-2 rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-400 hover:bg-amber-500/20 transition disabled:opacity-30 disabled:cursor-not-allowed"
            >
              🔄 Restock All ({needsRestockCount})
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-h-[560px] overflow-y-auto pr-1">
            {pantry.map((item) => {
              const soldOut = item.stock === 0;
              const isLow = item.stock <= item.threshold;
              const fillPercentage = (item.stock / Math.max(1, item.max_stock)) * 100;
              const isFull = item.stock >= item.max_stock;
              return (
                <div key={item.item_id} className="bg-stone-950/60 border border-stone-800/60 rounded-2xl p-4 flex flex-col justify-between">
                  <div>
                    <div className="flex justify-between items-start mb-1 gap-2">
                      <div>
                        <span className="font-bold text-sm text-stone-200 block leading-snug">{item.name}</span>
                        <span className="text-[10px] text-stone-600 uppercase tracking-wider font-bold">{item.category}</span>
                      </div>
                      {soldOut ? (
                        <span className="text-[9px] bg-rose-500/20 border border-rose-500/30 text-rose-300 font-extrabold uppercase tracking-wide px-2 py-0.5 rounded-md shrink-0">
                          Sold Out
                        </span>
                      ) : isLow ? (
                        <span className="text-[9px] bg-rose-500/10 border border-rose-500/20 text-rose-400 font-extrabold uppercase tracking-wide px-2 py-0.5 rounded-md animate-pulse shrink-0">
                          Low Stock Warning
                        </span>
                      ) : (
                        <span className="text-[9px] bg-stone-800 text-stone-400 font-bold px-2 py-0.5 rounded-md shrink-0">
                          Stable
                        </span>
                      )}
                    </div>
                    <div className="flex items-baseline gap-1.5 mt-1">
                      <span className={`text-xl font-black ${isLow ? "text-rose-400" : "text-stone-100"}`}>
                        {item.stock}
                      </span>
                      <span className="text-xs text-stone-600">/ {item.max_stock} items left</span>
                    </div>

                    {/* Progress Bar Visualizer */}
                    <div className="w-full bg-stone-900 rounded-full h-1.5 mt-3 overflow-hidden">
                      <div
                        className={`h-1.5 rounded-full transition-all duration-500 ${isLow ? "bg-rose-500" : "bg-amber-500"}`}
                        style={{ width: `${fillPercentage}%` }}
                      />
                    </div>
                  </div>

                  <button
                    onClick={() => handleRestock(item.item_id)}
                    disabled={isFull}
                    className="mt-4 w-full text-center py-1.5 bg-stone-900 hover:bg-stone-800 text-stone-400 hover:text-stone-200 text-[11px] font-bold rounded-xl border border-stone-800/60 transition disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                     Restock to Max Capacity
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* Product Sales Performance Summary */}
        <div className="bg-stone-900 border border-stone-800/80 rounded-[2rem] p-6 shadow-xl flex flex-col justify-between">
          <div>
            <h2 className="text-sm font-black text-stone-300 uppercase tracking-wider mb-4 flex items-center gap-2">
               Best Sellers (Volumes Sold)
            </h2>
            <div className="space-y-3.5">
              {bestSellers.map(([name, count]) => (
                <div key={name} className="flex justify-between items-center bg-stone-950/30 px-4 py-2.5 rounded-xl border border-stone-800/40">
                  <span className="text-xs text-stone-400 font-medium">{name}</span>
                  <span className="text-sm font-black text-amber-400 px-2.5 py-0.5 bg-amber-500/5 border border-amber-500/10 rounded-lg">
                    {count} sold
                  </span>
                </div>
              ))}
              {bestSellers.length === 0 && (
                <p className="text-stone-600 text-xs text-center py-6">No completed batches tracked today yet.</p>
              )}
            </div>
          </div>
          <div className="mt-4 pt-4 border-t border-stone-800/60 text-center">
            <span className="text-[10px] text-stone-500 block font-bold uppercase tracking-wider">Total Handled Batches</span>
            <span className="text-xs text-stone-300 font-bold">{completedOrders.length + orders.length} Orders Registered</span>
          </div>
        </div>

      </div>

      {/* LINE PIPELINE ORDERS CONTAINER */}
      <h2 className="text-sm font-black text-stone-400 uppercase tracking-wider mb-4 flex items-center gap-2">
         Live Active Orders Queue
      </h2>

      {orders.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 text-center border-2 border-dashed border-stone-800 rounded-[2rem] bg-stone-900/20">
          <span className="text-4xl mb-3"></span>
          <h3 className="font-bold text-stone-300">All Order Streams Cleared</h3>
          <p className="text-xs text-stone-500 mt-1 max-w-xs">
            New checkouts placed at the front counter will instantly pop up here in real time.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {orders.map((order) => (
            <div
              key={order.id}
              className="bg-stone-900 border border-stone-800/80 rounded-3xl p-5 flex flex-col justify-between shadow-xl relative overflow-hidden transition hover:border-stone-700/50"
            >
              <div>
                <div className="flex justify-between items-start gap-2 mb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-mono text-stone-500 tracking-wider">ORDER #{order.id}</span>
                      {/* DINE-IN: table badge */}
                      {order.table_number && (
                        <span className="text-[10px] font-black uppercase bg-amber-500 text-stone-950 px-2 py-0.5 rounded-md">
                          Table {order.table_number}
                        </span>
                      )}
                    </div>
                    <h3 className="font-extrabold text-white text-lg tracking-tight mt-0.5">{order.name}</h3>
                  </div>
                  <span
                    className={`text-[10px] font-black uppercase px-2.5 py-1 rounded-full tracking-wider border transition-colors ${
                      order.status === "Transit"
                        ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20"
                        : "bg-amber-500/10 text-amber-400 border-amber-500/20"
                    }`}
                  >
                    {order.status === "Transit"
                      ? order.table_number ? "🍽️ Serving" : "🛵 Transit"
                      : " Frying"}
                  </span>
                </div>

                <div className="space-y-1.5 text-xs text-stone-400 border-b border-stone-800/60 pb-3 mb-4">
                  <p>
                     <span className="font-medium text-stone-300">{order.phone}</span>
                  </p>
                  <p>
                     <span className="font-medium text-stone-300 leading-relaxed">{order.address}</span>
                  </p>
                  {/* DELIVERY: did the customer's GPS pin arrive? */}
                  {!order.table_number &&
                    (order.delivery_lat && order.delivery_lng ? (
                      <p className="font-medium text-emerald-400">📍 Location pinned</p>
                    ) : (
                      <p className="font-medium text-amber-500">⚠️ No GPS pin, call customer</p>
                    ))}
                  {/* DELIVERY: which rider has this order */}
                  {order.rider_id && (
                    <p>
                      🛵{" "}
                      <span className="font-medium text-emerald-400">
                        {riderName(order.rider_id) ?? "Rider assigned"}
                      </span>
                    </p>
                  )}
                </div>

                <div className="bg-stone-950/60 border border-stone-800/40 rounded-2xl p-3 mb-4">
                  <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider mb-1.5">Kitchen Slip</p>
                  <p className="text-sm font-bold text-stone-200 tracking-wide leading-relaxed whitespace-pre-line">
                    {order.items?.replace(/,\s*/g, "\n")}
                  </p>
                </div>
              </div>

              <div className="pt-3 border-t border-stone-800/60 mt-2 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <span className="text-[9px] text-stone-500 block font-bold uppercase tracking-wider">Collect Total</span>
                  <span className="text-base font-black text-emerald-400">Ksh {order.totalprice}</span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {order.status !== "Transit" &&
                    (order.table_number ? (
                      // DINE-IN: serve straight from the kitchen
                      <button
                        onClick={() => updateOrderStatus(order.id, "Transit")}
                        className="bg-amber-500 hover:bg-amber-600 text-stone-950 font-extrabold text-xs px-3.5 py-2.5 rounded-xl transition active:scale-95 flex items-center gap-1 shadow-md"
                      >
                        Serve
                      </button>
                    ) : (
                      // DELIVERY: pick a free rider, then dispatch
                      <div className="flex items-center gap-2">
                        <select
                          value={pickedRider[order.id] ?? ""}
                          onChange={(e) =>
                            setPickedRider((p) => ({ ...p, [order.id]: e.target.value }))
                          }
                          className="bg-stone-950 border border-stone-700 text-stone-200 text-xs rounded-xl px-2.5 py-2.5"
                        >
                          <option value="">
                            {availableRiders.length ? "Select rider…" : "No rider free"}
                          </option>
                          {availableRiders.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name}
                            </option>
                          ))}
                        </select>
                        <button
                          onClick={() => assignRider(order.id, pickedRider[order.id])}
                          disabled={!pickedRider[order.id]}
                          className="bg-amber-500 hover:bg-amber-600 text-stone-950 font-extrabold text-xs px-3.5 py-2.5 rounded-xl transition active:scale-95 shadow-md disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          Dispatch
                        </button>
                      </div>
                    ))}
                  <button
                    onClick={() => updateOrderStatus(order.id, "Delivered")}
                    className="bg-blue-600 hover:bg-blue-700 text-white font-extrabold text-xs px-3.5 py-2.5 rounded-xl transition active:scale-95 flex items-center gap-1 shadow-lg shadow-blue-900/20"
                  >
                    {order.table_number ? "✓ Mark Served" : "✓ Mark Delivered"}
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}