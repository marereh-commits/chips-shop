"use client";

import React, { useEffect, useRef, useState } from "react";
import { supabase } from "../supabase";

interface Order {
  id: number;
  name: string;
  phone: string;
  address: string;
  items: string;
  totalprice: number;
  status: string;
  rider_id: string | null;
  delivery_lat: number | null;
  delivery_lng: number | null;
}

interface Rider {
  id: string;
  name: string;
  status: string; // off_duty | available | busy
}

type Point = { lat: number; lng: number };

// Straight-line distance in km between two GPS points
const distanceKm = (a: Point, b: Point) => {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

export default function RiderPage() {
  const [riderId, setRiderId] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [rider, setRider] = useState<Rider | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [pos, setPos] = useState<Point | null>(null); // rider's live position
  const knownIds = useRef<Set<number>>(new Set());
  const firstLoad = useRef(true);

  // Identify the rider from their personal link (and remember it on this phone)
  useEffect(() => {
    const fromLink = new URLSearchParams(window.location.search).get("id");
    if (fromLink) localStorage.setItem("riderId", fromLink);
    setRiderId(fromLink ?? localStorage.getItem("riderId"));
    setChecked(true);
  }, []);

  const load = async (id: string) => {
    const [r, o] = await Promise.all([
      supabase.from("riders").select("id, name, status").eq("id", id).single(),
      supabase.from("orders").select("*").eq("rider_id", id).eq("status", "Transit").order("id"),
    ]);
    if (r.data) setRider(r.data);

    const list = (o.data ?? []) as Order[];
    const fresh = list.filter((x) => !knownIds.current.has(x.id));
    if (!firstLoad.current && fresh.length > 0) navigator.vibrate?.([300, 100, 300]);
    list.forEach((x) => knownIds.current.add(x.id));
    firstLoad.current = false;
    setOrders(list);
  };

  // Live updates: new assignments appear instantly
  useEffect(() => {
    if (!riderId) return;
    load(riderId);
    const channel = supabase
      .channel(`rider-${riderId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "orders" }, () => load(riderId))
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "riders", filter: `id=eq.${riderId}` },
        () => load(riderId)
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [riderId]);

  // Track the rider's position while on duty (for distance); upload it only while carrying an order
  const onDuty = !!rider && rider.status !== "off_duty";
  const delivering = orders.length > 0;
  useEffect(() => {
    if (!riderId || !onDuty || !("geolocation" in navigator)) return;
    let last = 0;
    const watchId = navigator.geolocation.watchPosition(
      (p) => {
        const here = { lat: p.coords.latitude, lng: p.coords.longitude };
        setPos(here);

        if (!delivering) return;
        if (Date.now() - last < 10000) return;
        last = Date.now();
        supabase
          .from("riders")
          .update({
            lat: here.lat,
            lng: here.lng,
            location_updated_at: new Date().toISOString(),
          })
          .eq("id", riderId)
          .then(() => {});
      },
      (err) => console.error("GPS error:", err.message),
      { enableHighAccuracy: true, maximumAge: 5000 }
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, [riderId, onDuty, delivering]);

  // Keep the screen awake while on duty so GPS keeps reporting
  useEffect(() => {
    if (!rider || rider.status === "off_duty") return;
    let lock: any;
    (navigator as any).wakeLock?.request("screen").then((l: any) => (lock = l)).catch(() => {});
    return () => {
      lock?.release?.();
    };
  }, [rider?.status]);

  const toggleDuty = async () => {
    if (!rider || rider.status === "busy") return;
    const next = rider.status === "available" ? "off_duty" : "available";
    await supabase.from("riders").update({ status: next }).eq("id", rider.id);
    load(rider.id);
  };

  const markDelivered = async (orderId: number) => {
    if (!riderId || !confirm("Confirm this order has been delivered?")) return;
    const { error } = await supabase
      .from("orders")
      .update({ status: "Delivered", delivered_at: new Date().toISOString() })
      .eq("id", orderId)
      .eq("rider_id", riderId);
    if (error) alert("Could not update. Check your connection and try again.");
    else load(riderId);
  };

  // Opens Google Maps turn-by-turn from the rider's current position to the customer's pin.
  // No origin is given, so Maps starts from wherever the rider is right now.
  const mapsLink = (o: Order) => {
    const destination =
      o.delivery_lat && o.delivery_lng
        ? `${o.delivery_lat},${o.delivery_lng}`
        : encodeURIComponent(o.address || "");
    return `https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=two-wheeler&dir_action=navigate`;
  };

  if (!checked) return null;

  if (!riderId) {
    return (
      <div className="min-h-screen bg-stone-950 text-stone-300 flex items-center justify-center p-6 text-center text-sm">
        Open your personal rider link to use this page.
      </div>
    );
  }

  const statusLabel =
    rider?.status === "busy" ? "On delivery" : rider?.status === "available" ? "On duty" : "Off duty";

  return (
    <div className="min-h-screen bg-stone-950 text-stone-100 p-4 font-sans">
      <div className="mx-auto max-w-md">
        <div className="flex items-center justify-between mb-5">
          <div>
            <h1 className="text-xl font-black tracking-tight">{rider?.name ?? "Rider"}</h1>
            <p className="text-xs text-stone-500">{statusLabel}</p>
          </div>
          <button
            onClick={toggleDuty}
            disabled={rider?.status === "busy"}
            className={`text-xs font-extrabold px-4 py-2.5 rounded-xl transition disabled:opacity-40 ${
              rider?.status === "available"
                ? "bg-stone-800 text-stone-300"
                : "bg-emerald-500 text-stone-950"
            }`}
          >
            {rider?.status === "available" ? "Go off duty" : "Go on duty"}
          </button>
        </div>

        {orders.length === 0 ? (
          <div className="text-center border-2 border-dashed border-stone-800 rounded-3xl py-16 px-6 text-stone-500 text-sm">
            {rider?.status === "available"
              ? "Waiting for the kitchen to assign you an order…"
              : "Go on duty to receive orders."}
          </div>
        ) : (
          <div className="space-y-4">
            {orders.map((o) => (
              <div key={o.id} className="bg-stone-900 border border-stone-800 rounded-3xl p-5 shadow-xl">
                <div className="flex justify-between items-start mb-3">
                  <div>
                    <span className="text-[10px] font-mono text-stone-500">ORDER #{o.id}</span>
                    <h2 className="font-extrabold text-lg leading-tight">{o.name}</h2>
                  </div>
                  <span className="text-[10px] font-black uppercase px-2.5 py-1 rounded-full border bg-emerald-500/10 text-emerald-400 border-emerald-500/20">
                    🛵 Transit
                  </span>
                </div>

                <p className="text-sm text-stone-300 mb-2 leading-relaxed">{o.address}</p>

                {/* Distance from the rider to the customer's pin */}
                {o.delivery_lat && o.delivery_lng ? (
                  <p className="text-xs text-stone-400 mb-3">
                    📍{" "}
                    {pos
                      ? `${distanceKm(pos, { lat: o.delivery_lat, lng: o.delivery_lng }).toFixed(1)} km away`
                      : "Getting your position…"}
                  </p>
                ) : (
                  <p className="text-xs text-amber-500 mb-3">
                    No GPS pin on this order. Call the customer to confirm the location.
                  </p>
                )}

                <div className="bg-stone-950/60 border border-stone-800/40 rounded-2xl p-3 mb-3">
                  <p className="text-sm font-bold text-stone-200 whitespace-pre-line leading-relaxed">
                    {o.items?.replace(/,\s*/g, "\n")}
                  </p>
                </div>

                <div className="flex justify-between items-center mb-4">
                  <span className="text-[10px] text-stone-500 font-bold uppercase tracking-wider">Collect Total</span>
                  <span className="font-black text-emerald-400">Ksh {o.totalprice}</span>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <a
                    href={mapsLink(o)}
                    target="_blank"
                    rel="noreferrer"
                    className="text-center text-xs font-bold py-3 rounded-xl border border-stone-700 hover:bg-stone-800"
                  >
                    Navigate
                  </a>
                  <a
                    href={`tel:${o.phone}`}
                    className="text-center text-xs font-bold py-3 rounded-xl border border-stone-700 hover:bg-stone-800"
                  >
                    Call
                  </a>
                  <button
                    onClick={() => markDelivered(o.id)}
                    className="text-xs font-extrabold py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white active:scale-95"
                  >
                    Delivered
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}