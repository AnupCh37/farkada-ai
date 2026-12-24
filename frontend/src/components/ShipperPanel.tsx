"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { apiFetch } from "@/lib/api";
import { subscribeToDataChanges } from "@/lib/events";
import type { LiveUpdatesStatus } from "@/lib/events";
import SearchableStopInput from "@/components/SearchableStopInput";

const CorridorMap = dynamic(() => import("@/components/CorridorMap"), {
  ssr: false,
  loading: () => (
    <div className="w-full h-80 rounded-xl bg-slate-100 flex items-center justify-center text-sm text-slate-500">
      Loading map...
    </div>
  ),
});

interface TripMatch {
  trip_id: string;
  driver_id: string;
  route: string[];
  departure_date: string;
  remaining_capacity: number;
  request_capacity: number;
  can_accept: boolean;
}

interface TransportRequest {
  request_id: string;
  shipper_id: string;
  status: "pending" | "accepted" | "in_transit" | "delivered" | "cancelled";
  assigned_driver_id: string | null;
  start: string;
  end: string;
  weight: number;
  category: string;
  item_description: string;
  departure_date: string;
  trip_id: string | null;
  route: string[];
  picked_up_at: string | null;
  delivered_at: string | null;
}

interface AssignedTrip {
  trip_id: string;
  driver_id: string;
  route: string[];
  status: string;
}

interface RequestResult {
  request: TransportRequest;
  matching_trips: TripMatch[];
  assigned_trip?: AssignedTrip;
}

interface ShipperPanelProps {
  shipperName: string;
  shipperId: string;
}

type ShipmentTab = "current" | "past" | "cancelled";

const SHIPMENT_CATEGORIES = [
  "Chemical goods",
  "Heavy metals",
  "Farming goods",
  "Industrial items",
];

function localDateString(dayOffset = 0) {
  const date = new Date();
  date.setDate(date.getDate() + dayOffset);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export default function ShipperPanel({ shipperName, shipperId }: ShipperPanelProps) {
  const [nodes, setNodes] = useState<string[]>([]);
  const [requests, setRequests] = useState<TransportRequest[]>([]);
  const [blockedEdge, setBlockedEdge] = useState<string[] | null>(null);
  const [start, setStart] = useState("Malekhu");
  const [end, setEnd] = useState("Kalimati");
  const [weight, setWeight] = useState(300);
  const [category, setCategory] = useState(SHIPMENT_CATEGORIES[0]);
  const [itemDescription, setItemDescription] = useState("");
  const [departureDate, setDepartureDate] = useState(localDateString(1));
  const [result, setResult] = useState<RequestResult | null>(null);
  const [shipmentTab, setShipmentTab] = useState<ShipmentTab>("current");
  const [loading, setLoading] = useState(false);
  const [loadingRequests, setLoadingRequests] = useState(true);
  const [liveUpdatesStatus, setLiveUpdatesStatus] = useState<LiveUpdatesStatus>("connecting");
  const [liveUpdatesMessage, setLiveUpdatesMessage] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function refreshRequests() {
    const data = await apiFetch("/api/requests");
    setRequests(data);
  }

  useEffect(() => {
    Promise.all([apiFetch("/api/corridor"), apiFetch("/api/requests")])
      .then(([corridorData, requestData]) => {
        setNodes(corridorData.nodes || []);
        setBlockedEdge(corridorData.blocked_edge || null);
        setRequests(requestData);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Could not load shipper data."))
      .finally(() => setLoadingRequests(false));
  }, []);

  async function toggleRoadblock() {
    setError(null);
    try {
      const body = blockedEdge ? {} : { node_a: "Malekhu", node_b: "Dhading" };
      const data = await apiFetch("/api/disruption", {
        method: "POST",
        body: JSON.stringify(body),
      });
      setBlockedEdge(data.blocked_edge || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update roadblock.");
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setResult(null);
    if (!nodes.includes(start) || !nodes.includes(end)) {
      setError("Choose pickup and drop-off stops from the suggestions.");
      return;
    }
    setLoading(true);

    try {
      const data = await apiFetch("/api/requests", {
        method: "POST",
        body: JSON.stringify({
          shipper_name: shipperName,
          start,
          end,
          weight: Number(weight),
          category,
          item_description: itemDescription,
          departure_date: departureDate,
        }),
      });
      setResult(data);
      await refreshRequests();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not submit transport request.");
    } finally {
      setLoading(false);
    }
  }

  const latestRequestId = result?.request.request_id;
  const refreshDashboard = useCallback(async () => {
    setError(null);
    try {
      const [requestData, latestStatus] = await Promise.all([
        apiFetch("/api/requests"),
        latestRequestId
          ? apiFetch(`/api/requests/${latestRequestId}`)
          : Promise.resolve(null),
      ]);
      setRequests(requestData);
      if (latestStatus && latestRequestId) {
        setResult((currentResult) =>
          currentResult?.request.request_id === latestRequestId
            ? {
                request: latestStatus.request,
                matching_trips: latestStatus.matching_trips,
                assigned_trip: latestStatus.trip || undefined,
              }
            : currentResult
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh shipment statuses.");
    }
  }, [latestRequestId]);

  useEffect(
    () =>
      subscribeToDataChanges(refreshDashboard, (status, message) => {
        setLiveUpdatesStatus(status);
        setLiveUpdatesMessage(message || null);
      }),
    [refreshDashboard]
  );

  async function cancelRequest(requestId: string) {
    if (!window.confirm(`Cancel shipment ${requestId}? This cannot be undone.`)) return;
    setError(null);
    setCancellingId(requestId);
    try {
      const request = await apiFetch(`/api/requests/${requestId}/cancel`, {
        method: "POST",
      });
      await refreshRequests();
      if (result?.request.request_id === requestId) {
        setResult({ ...result, request, assigned_trip: undefined, matching_trips: [] });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel shipment request.");
    } finally {
      setCancellingId(null);
    }
  }

  const requestsByTab: Record<ShipmentTab, TransportRequest[]> = {
    current: requests.filter(
      (request) =>
        request.status === "pending" ||
        request.status === "accepted" ||
        request.status === "in_transit"
    ),
    past: requests.filter((request) => request.status === "delivered"),
    cancelled: requests.filter((request) => request.status === "cancelled"),
  };
  const visibleRequests = requestsByTab[shipmentTab];

  return (
    <div className="max-w-xl mx-auto p-6 bg-white rounded-2xl shadow-md border space-y-6">
      <div>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-xl font-bold text-slate-900">Request Backhaul Transport</h2>
        </div>
        <p className="text-xs text-slate-500">Shipper ID: {shipperId}</p>
        <p className="mt-1 text-sm text-slate-600">
          Post your load for a planned trip. Drivers can accept requests that fit their route and remaining capacity.
        </p>
        <p className="mt-1 text-xs text-slate-500" role="status" aria-live="polite">
          {liveUpdatesStatus === "connected"
            ? "Live updates connected."
            : liveUpdatesStatus === "paused"
              ? "Live updates paused while this tab is hidden."
              : liveUpdatesStatus === "connecting"
                ? "Connecting to live updates..."
                : "Reconnecting to live updates..."}
          {liveUpdatesMessage ? ` ${liveUpdatesMessage}` : ""}
        </p>
      </div>

      {blockedEdge && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
          Simulated roadblock: <strong>{blockedEdge[0]} ↔ {blockedEdge[1]}</strong>
        </div>
      )}

      <details className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
        <summary className="cursor-pointer text-xs font-semibold text-slate-600">
          Demo controls
        </summary>
        <p className="mt-2 text-xs text-slate-500">
          Simulate a blocked road for demonstration only. This does not report live traffic.
        </p>
        <button
          type="button"
          onClick={toggleRoadblock}
          className={`mt-2 rounded-lg px-3 py-1.5 text-xs font-semibold text-white transition ${
            blockedEdge ? "bg-emerald-600 hover:bg-emerald-700" : "bg-red-600 hover:bg-red-700"
          }`}
        >
          {blockedEdge ? "Clear simulated roadblock" : "Simulate roadblock"}
        </button>
      </details>

      {error && (
        <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="shipper-pickup-stop" className="block text-sm font-medium text-slate-700 mb-1">Pickup stop</label>
            <SearchableStopInput
              id="shipper-pickup-stop"
              listId="shipper-pickup-stop-options"
              stops={nodes}
              value={start}
              onChange={(nextStart) => {
                setStart(nextStart);
                if (nextStart === end) {
                  setEnd(nodes.find((node) => node !== nextStart) || "");
                }
              }}
            />
          </div>
          <div>
            <label htmlFor="shipper-dropoff-stop" className="block text-sm font-medium text-slate-700 mb-1">Drop-off stop</label>
            <SearchableStopInput
              id="shipper-dropoff-stop"
              listId="shipper-dropoff-stop-options"
              stops={nodes.filter((node) => node !== start)}
              value={end}
              onChange={setEnd}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Load weight (kg)</label>
            <input
              type="number"
              value={weight}
              onChange={(event) => setWeight(Number(event.target.value))}
              min={1}
              step={1}
              className="w-full p-2 border rounded-lg text-slate-900"
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Package category</label>
            <select
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              className="w-full p-2 border rounded-lg text-slate-900"
            >
              {SHIPMENT_CATEGORIES.map((shipmentCategory) => (
                <option key={shipmentCategory} value={shipmentCategory}>{shipmentCategory}</option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Item description</label>
          <input
            type="text"
            value={itemDescription}
            onChange={(event) => setItemDescription(event.target.value)}
            maxLength={120}
            placeholder="Describe the item being shipped"
            className="w-full p-2 border rounded-lg text-slate-900"
            required
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Planned travel date</label>
          <input
            type="date"
            value={departureDate}
            min={localDateString()}
            onChange={(event) => setDepartureDate(event.target.value)}
            className="w-full p-2 border rounded-lg text-slate-900"
            required
          />
        </div>

        <button
          type="submit"
          disabled={loading || nodes.length === 0}
          className="w-full py-2.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white font-semibold rounded-lg transition"
        >
          {loading ? "Posting request..." : "Post Transport Request"}
        </button>
      </form>

      <section className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-sm font-bold uppercase tracking-wide text-slate-700">
            Your shipment requests ({requests.length})
          </h3>
          {loadingRequests && <p className="shrink-0 text-xs text-slate-500">Loading...</p>}
        </div>
        <div className="grid grid-cols-3 gap-2" role="tablist" aria-label="Shipment history">
          {(["current", "past", "cancelled"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={shipmentTab === tab}
              onClick={() => setShipmentTab(tab)}
              className={`rounded-lg border px-3 py-2 text-sm font-semibold capitalize ${
                shipmentTab === tab
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200 text-slate-600 hover:bg-slate-50"
              }`}
            >
              {tab} <span className="opacity-75">({requestsByTab[tab].length})</span>
            </button>
          ))}
        </div>
        <div className="space-y-2">
          {visibleRequests.map((request) => (
            <div key={request.request_id} className="flex items-center justify-between gap-3 rounded-xl border p-3">
              <div>
                <p className="text-sm font-semibold text-slate-900">
                  {request.category} · {request.item_description} · {request.weight} kg
                </p>
                <p className="text-xs text-slate-600">
                  {request.request_id} · {request.start} → {request.end} · {request.departure_date}
                </p>
                <p className="text-xs capitalize text-slate-500">
                  {request.status === "accepted"
                    ? "Accepted · awaiting pickup"
                    : request.status === "in_transit"
                      ? "Picked up · in transit"
                      : request.status.replace("_", " ")}
                </p>
                {(request.assigned_driver_id || request.picked_up_at || request.delivered_at) && (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-xs text-slate-500">More shipment details</summary>
                    <div className="mt-1 space-y-0.5 text-xs text-slate-500">
                      {request.assigned_driver_id && (
                        <p>Driver {request.assigned_driver_id} · Trip {request.trip_id}</p>
                      )}
                      {request.picked_up_at && <p>Picked up: {request.picked_up_at}</p>}
                      {request.delivered_at && <p>Delivered: {request.delivered_at}</p>}
                    </div>
                  </details>
                )}
              </div>
              {(request.status === "pending" || request.status === "accepted") && (
                <button
                  type="button"
                  onClick={() => cancelRequest(request.request_id)}
                  disabled={cancellingId !== null}
                  className="shrink-0 rounded-lg border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
                >
                  {cancellingId === request.request_id ? "Cancelling..." : "Cancel"}
                </button>
              )}
            </div>
          ))}
          {!loadingRequests && visibleRequests.length === 0 && (
            <p className="text-sm text-slate-500">
              {shipmentTab === "current"
                ? "No current shipments."
                : shipmentTab === "past"
                  ? "No delivered shipments yet."
                  : "No cancelled shipments."}
            </p>
          )}
        </div>
      </section>

      {result && (
        <section className="p-4 bg-slate-50 border rounded-xl space-y-3">
          <div className="text-sm text-slate-800">
            <p className={`font-semibold ${result.request.status === "pending" ? "text-amber-700" : "text-emerald-700"}`}>
              Request {result.request.request_id}: {result.request.status.replace("_", " ")}
              {result.assigned_trip ? ` · Driver ${result.assigned_trip.driver_id}` : ""}
            </p>
            <p className="mt-1">
              {result.request.start} → {result.request.end} · {result.request.departure_date}
            </p>
          </div>
          {result.request.status === "pending" && result.matching_trips.length === 0 && (
            <p className="text-xs text-slate-600">No matching planned trip yet.</p>
          )}
          <details className="rounded-lg border border-slate-200 bg-white px-3 py-2">
            <summary className="cursor-pointer text-xs font-semibold text-slate-600">
              Route and matching details
            </summary>
            <div className="mt-3 space-y-3">
              {result.request.status === "pending" && result.matching_trips.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-slate-600">
                    Matching planned trips ({result.matching_trips.length})
                  </h3>
                  {result.matching_trips.map((trip) => (
                    <div key={trip.trip_id} className="rounded-lg border bg-slate-50 p-3 text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">{trip.driver_id} · {trip.departure_date}</span>
                        <span className={trip.can_accept ? "font-semibold text-emerald-700" : "font-semibold text-amber-700"}>
                          {trip.can_accept ? "Capacity available" : "Not enough capacity"}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-600">{trip.route.join(" → ")}</p>
                      <p className="mt-1 text-xs text-slate-600">
                        {trip.request_capacity} kg available on this load&apos;s route segment
                      </p>
                    </div>
                  ))}
                </div>
              )}
              {result.assigned_trip && (
                <p className="text-xs text-slate-600">
                  Assigned trip route: {result.assigned_trip.route.join(" → ")}
                </p>
              )}
              <div>
                <span className="mb-2 block text-xs font-semibold text-slate-700">
                  Route preview (not live truck tracking)
                </span>
                <CorridorMap
                  route={
                    result.assigned_trip?.route ||
                    result.matching_trips[0]?.route ||
                    result.request.route
                  }
                  feederRoute={[]}
                  blockedEdge={blockedEdge}
                  shipperPickupNode={result.request.start}
                  shipperDropoffNode={result.request.end}
                />
              </div>
            </div>
          </details>
        </section>
      )}
    </div>
  );
}
