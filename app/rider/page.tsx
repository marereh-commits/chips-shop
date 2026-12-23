"use client";

import React, { useEffect, useRef, useState } from "react";
import "leaflet/dist/leaflet.css";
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
type Route = { coords: [number, number][]; minutes: number; km: number };

const SESSION_MS = 12 * 60 * 60 * 1000; // a login lasts one 12-hour shift

// Straight-line distance in km (fallback when no road route is available)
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

// ---------- Map (Leaflet + OpenStreetMap, loaded in the browser only) ----------
function DeliveryMap({
  me,
  dest,
  line,
}: {
  me: Point | null;
  dest: Point | null;
  line: [number, number][] | null;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<any>(null);
  const ly = useRef<any>({});
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const L = (await import("leaflet")).default;
      if (cancelled || !el.current || map.current) return;
      const m = L.map(el.current, { zoomControl: false }).setView([3.1199, 35.5964], 14);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: "© OpenStreetMap",
      }).addTo(m);
      map.current = m;
      ly.current = { L };
      setTimeout(() => m.invalidateSize(), 100);
      setReady(true);
    })();
    return () => {
      cancelled = true;
      map.current?.remove();
      map.current = null;
      ly.current = {};
      setReady(false);
    };
  }, []);

  useEffect(() => {
    const m = map.current;
    const L = ly.current.L;
    if (!ready || !m || !L) return;

    // Rider (blue dot)
    if (me) {
      if (ly.current.me) ly.current.me.setLatLng([me.lat, me.lng]);
      else
        ly.current.me = L.marker([me.lat, me.lng], {
          interactive: false,
          icon: L.divIcon({
            className: "",
            iconSize: [22, 22],
            iconAnchor: [11, 11],
            html: '<div style="width:22px;height:22px;border-radius:50%;background:#2563eb;border:4px solid #fff;box-shadow:0 1px 6px rgba(0,0,0,.4);box-sizing:border-box"></div>',
          }),
        }).addTo(m);
    }

    // Customer (red pin)
    if (dest) {
      if (ly.current.pin) ly.current.pin.setLatLng([dest.lat, dest.lng]);
      else
        ly.current.pin = L.marker([dest.lat, dest.lng], {
          interactive: false,
          icon: L.divIcon({
            className: "",
            iconSize: [28, 28],
            iconAnchor: [14, 14],
            html: '<div style="width:28px;height:28px;border-radius:50%;background:#dc2626;border:4px solid #fff;box-shadow:0 1px 6px rgba(0,0,0,.4);box-sizing:border-box;display:flex;align-items:center;justify-content:center"><div style="width:8px;height:8px;border-radius:50%;background:#fff"></div></div>',
          }),
        }).addTo(m);
    } else if (ly.current.pin) {
      ly.current.pin.remove();
      ly.current.pin = undefined;
    }

    // Route: road route if we have it, otherwise a dashed straight line
    if (ly.current.line) {
      ly.current.line.remove();
      ly.current.line = undefined;
    }
    const pts: [number, number][] | null =
      line ?? (me && dest ? [[me.lat, me.lng], [dest.lat, dest.lng]] : null);
    if (pts) {
      ly.current.line = L.polyline(pts, {
        color: "#f59e0b",
        weight: 6,
        opacity: 0.95,
        dashArray: line ? undefined : "8 10",
      }).addTo(m);
    }

    // Re-frame only when the destination changes or the first GPS fix arrives
    const key = `${dest ? `${dest.lat},${dest.lng}` : "none"}|${me ? "fix" : "nofix"}`;
    if (ly.current.fitKey !== key) {
      ly.current.fitKey = key;
      if (me && dest) {
        m.fitBounds(
          L.latLngBounds([[me.lat, me.lng], [dest.lat, dest.lng]]),
          { padding: [50, 50] }
        );
      } else if (me) m.setView([me.lat, me.lng], 16);
      else if (dest) m.setView([dest.lat, dest.lng], 16);
    }
  }, [ready, me, dest, line]);

  return <div ref={el} className="absolute inset-0" />;
}

// ---------- Page ----------
export default function RiderPage() {
  const [riderId, setRiderId] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [rider, setRider] = useState<Rider | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [pos, setPos] = useState<Point | null>(null); // rider's live position
  const [route, setRoute] = useState<Route | null>(null);
  const knownIds = useRef<Set<number>>(new Set());
  const firstLoad = useRef(true);
  const posRef = useRef<Point | null>(null);
  posRef.current = pos;

  // PIN login state
  const [phone, setPhone] = useState("");
  const [pin, setPin] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);

  // Restore a saved login (valid for one 12-hour shift)
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("riderSession") || "null");
      if (saved?.id && Date.now() - saved.at < SESSION_MS) setRiderId(saved.id);
      else localStorage.removeItem("riderSession");
    } catch {
      localStorage.removeItem("riderSession");
    }
    setChecked(true);
  }, []);

  const login = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loggingIn) return;
    setLoggingIn(true);
    setLoginError(null);

    const { data, error } = await supabase.rpc("rider_login", { p_phone: phone, p_pin: pin });
    setLoggingIn(false);

    if (error || !data || data.length === 0) {
      setLoginError("Couldn't reach the server. Check your connection and try again.");
      return;
    }
    const result = data[0];
    if (result.out_status === "locked") {
      setLoginError("Too many wrong attempts. Try again in 15 minutes.");
      return;
    }
    if (result.out_status !== "ok") {
      setLoginError("Wrong phone number or PIN.");
      setPin("");
      return;
    }

    localStorage.setItem("riderSession", JSON.stringify({ id: result.out_id, at: Date.now() }));
    setPin("");
    setRiderId(result.out_id);
  };

  const logout = async () => {
    if (rider?.status === "busy") {
      alert("Finish your current delivery before logging out.");
      return;
    }
    // Make sure a logged-out rider doesn't stay in the kitchen's dropdown
    if (riderId && rider?.status === "available") {
      await supabase.from("riders").update({ status: "off_duty" }).eq("id", riderId);
    }
    localStorage.removeItem("riderSession");
    knownIds.current.clear();
    firstLoad.current = true;
    setRider(null);
    setOrders([]);
    setRoute(null);
    setRiderId(null);
  };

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

  // Track the rider's position while on duty; upload it only while carrying an order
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

  // The order on screen (a rider only ever holds one at a time)
  const order = orders[0] ?? null;
  const dest: Point | null =
    order?.delivery_lat && order?.delivery_lng
      ? { lat: order.delivery_lat, lng: order.delivery_lng }
      : null;
  const destKey = dest ? `${dest.lat},${dest.lng}` : null;
  const hasFix = !!pos;

  // Road route + ETA from OpenStreetMap's public routing service, refreshed every minute
  useEffect(() => {
    if (!destKey || !hasFix) {
      setRoute(null);
      return;
    }
    const [dLat, dLng] = destKey.split(",").map(Number);
    let cancelled = false;
    const fetchRoute = async () => {
      const here = posRef.current;
      if (!here) return;
      try {
        const res = await fetch(
          `https://router.project-osrm.org/route/v1/driving/${here.lng},${here.lat};${dLng},${dLat}?overview=full&geometries=geojson`
        );
        const json = await res.json();
        const r = json.routes?.[0];
        if (!cancelled && r) {
          setRoute({
            coords: r.geometry.coordinates.map(([x, y]: number[]) => [y, x] as [number, number]),
            minutes: Math.max(1, Math.round(r.duration / 60)),
            km: r.distance / 1000,
          });
        }
      } catch {
        /* no route available: the map falls back to a straight line */
      }
    };
    fetchRoute();
    const t = setInterval(fetchRoute, 60000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [destKey, hasFix]);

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

  // Google Maps turn-by-turn from the rider's current position to the customer's pin
  const mapsLink = (o: Order) => {
    const destination =
      o.delivery_lat && o.delivery_lng
        ? `${o.delivery_lat},${o.delivery_lng}`
        : encodeURIComponent(o.address || "");
    return `https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=two-wheeler&dir_action=navigate`;
  };

  if (!checked) return null;

  // ---------- Login screen ----------
  if (!riderId) {
    return (
      <div className="relative min-h-screen overflow-hidden bg-stone-900 font-sans text-stone-900">
        {/* Full-page background image: save your picture as public/rider-hero.jpg */}
        <img src="/images/rider-hero.jpg" alt="" className="absolute inset-0 h-full w-full object-cover" />
        <div className="absolute inset-0 bg-gradient-to-l from-black/75 via-black/35 to-black/10" />

        <div className="relative z-10 flex min-h-screen items-center justify-end px-4 py-8 sm:px-10 lg:px-20">
        <form
          onSubmit={login}
          className="w-full max-w-sm space-y-4 rounded-3xl bg-white/95 p-7 shadow-2xl backdrop-blur"
        >
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-amber-600">
              Seasons Hotel
            </p>
            <h1 className="text-3xl font-black leading-tight tracking-tight">Rider Login</h1>
          </div>

          <div>
            <label className="block text-[10px] font-bold uppercase tracking-wider text-stone-500 mb-1">
              Phone Number
            </label>
            <input
              type="tel"
              required
              inputMode="tel"
              autoComplete="off"
              placeholder=""
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full bg-stone-50 border border-stone-300 rounded-xl px-4 py-3 text-sm font-mono focus:outline-none focus:border-amber-500"
            />
          </div>

          <div>
            <label className="block text-[10px] font-bold uppercase tracking-wider text-stone-500 mb-1">
              PIN
            </label>
            <input
              type="password"
              required
              inputMode="numeric"
              pattern="[0-9]*"
              minLength={4}
              maxLength={6}
              autoComplete="off"
              placeholder=""
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
              className="w-full bg-stone-50 border border-stone-300 rounded-xl px-4 py-3 text-sm font-mono tracking-widest focus:outline-none focus:border-amber-500"
            />
          </div>

          {loginError && (
            <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
              {loginError}
            </p>
          )}

          <button
            type="submit"
            disabled={loggingIn}
            className="w-full bg-amber-500 hover:bg-amber-600 text-stone-950 font-extrabold text-sm py-3.5 rounded-xl transition active:scale-95 disabled:opacity-50"
          >
            {loggingIn ? "Checking…" : "Log in"}
          </button>
        </form>
        </div>
      </div>
    );
  }

  // ---------- Map-first screen ----------
  const statusLabel =
    rider?.status === "busy" ? "On delivery" : rider?.status === "available" ? "On duty" : "Off duty";

  const km = route ? route.km : pos && dest ? distanceKm(pos, dest) : null;

  return (
    <div className="relative h-[100dvh] overflow-hidden bg-stone-200 font-sans text-stone-900">
      {/* Map */}
      <div className="absolute inset-x-0 top-0 h-[46%]">
        <DeliveryMap me={pos} dest={dest} line={route?.coords ?? null} />
      </div>

      {/* Top bar */}
      <div className="absolute left-4 right-4 top-4 z-[1100] flex items-center justify-between">
        <div className="rounded-full bg-white px-4 py-2.5 text-sm font-extrabold shadow-md">
          {rider?.name ?? "Rider"} · {statusLabel}
        </div>
        <button
          onClick={logout}
          className="min-h-[44px] rounded-full bg-white px-4 text-sm font-bold shadow-md"
        >
          Log out
        </button>
      </div>

      {/* Bottom sheet */}
      <div className="absolute inset-x-0 bottom-0 top-[42%] z-[1100] flex flex-col gap-2.5 overflow-y-auto rounded-t-[28px] bg-white px-5 pb-5 pt-3 shadow-[0_-6px_20px_rgba(0,0,0,0.12)]">
        <div className="mx-auto mb-1 h-[5px] w-11 shrink-0 rounded-full bg-stone-300" />

        {order ? (
          <>
            <div className="flex items-center justify-between">
              <h1 className="text-[22px] font-extrabold leading-tight">{order.name}</h1>
              <span className="rounded-full bg-stone-100 px-2.5 py-1 text-xs font-bold">#{order.id}</span>
            </div>
            <p className="text-sm text-stone-600">{order.address}</p>

            {dest ? (
              <div className="flex flex-wrap gap-2">
                <span className="rounded-full bg-amber-100 px-3 py-1.5 text-sm font-extrabold text-amber-900">
                  {km !== null ? `${km.toFixed(1)} km` : "Getting your position…"}
                </span>
                {route && (
                  <span className="rounded-full bg-stone-100 px-3 py-1.5 text-sm font-bold">
                    about {route.minutes} min
                  </span>
                )}
              </div>
            ) : (
              <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
                No GPS pin on this order. Call the customer to confirm the location.
              </p>
            )}

            <div className="flex items-center justify-between gap-3 text-sm font-bold">
              <span className="whitespace-pre-line">{order.items?.replace(/,\s*/g, "\n")}</span>
              <span className="shrink-0 text-xl font-black">Ksh {order.totalprice}</span>
            </div>

            <div className="mt-auto flex gap-2.5 pt-1">
              <a
                href={mapsLink(order)}
                target="_blank"
                rel="noreferrer"
                className="flex min-h-[56px] flex-1 items-center justify-center rounded-2xl bg-stone-900 text-base font-extrabold text-white"
              >
                Navigate
              </a>
              <a
                href={`tel:${order.phone}`}
                aria-label="Call customer"
                className="flex min-h-[56px] w-14 items-center justify-center rounded-2xl border-2 border-stone-900 text-stone-900"
              >
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z" />
                </svg>
              </a>
            </div>
            <button
              onClick={() => markDelivered(order.id)}
              className="min-h-[56px] shrink-0 rounded-2xl bg-green-700 text-[17px] font-black text-white active:scale-[0.99]"
            >
              Delivered
            </button>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
            <h1 className="text-xl font-extrabold">
              {rider?.status === "available" ? "You're on duty" : "You're off duty"}
            </h1>
            <p className="max-w-xs text-sm text-stone-600">
              {rider?.status === "available"
                ? "Waiting for the kitchen to assign you an order. Keep this page open."
                : "Go on duty to receive orders from the kitchen."}
            </p>
            <button
              onClick={toggleDuty}
              className={`min-h-[56px] w-full max-w-xs rounded-2xl text-base font-extrabold ${
                rider?.status === "available"
                  ? "border-2 border-stone-900 text-stone-900"
                  : "bg-green-700 text-white"
              }`}
            >
              {rider?.status === "available" ? "Go off duty" : "Go on duty"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}