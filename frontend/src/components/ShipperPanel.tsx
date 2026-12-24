"use client";

import { FormEvent, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { apiFetch } from "@/lib/api";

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
  start: string;
  end: string;
  weight: number;
  category: string;
  item_description: string;
  departure_date: string;
  trip_id: string | null;
  route: string[];
}

interface AssignedTrip {
  driver_id: string;
  route: string[];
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
  const [loading, setLoading] = useState(false);
  const [loadingRequests, setLoadingRequests] = useState(true);
  const [refreshingStatus, setRefreshingStatus] = useState(false);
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

  async function refreshRequestStatus() {
    if (!result) return;
    setError(null);
    setRefreshingStatus(true);
    try {
      const status = await apiFetch(`/api/requests/${result.request.request_id}`);
      setResult({ ...result, request: status.request, assigned_trip: status.trip || undefined });
      await refreshRequests();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh request status.");
    } finally {
      setRefreshingStatus(false);
    }
  }

  async function cancelRequest(requestId: string) {
    setError(null);
    setCancellingId(requestId);
    try {
      const request = await apiFetch(`/api/requests/${requestId}/cancel`, {
        method: "POST",
      });
      await refreshRequests();
      if (result?.request.request_id === requestId) {
        setResult({ ...result, request, assigned_trip: undefined });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel shipment request.");
    } finally {
      setCancellingId(null);
    }
  }

  return (
    <div className="max-w-xl mx-auto p-6 bg-white rounded-2xl shadow-md border space-y-6">
      <div>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-xl font-bold text-slate-900">Request Backhaul Transport</h2>
          <button
            type="button"
            onClick={toggleRoadblock}
            className={`shrink-0 px-3 py-1.5 rounded-lg text-sm font-semibold text-white transition ${
              blockedEdge ? "bg-emerald-600 hover:bg-emerald-700" : "bg-red-600 hover:bg-red-700"
            }`}
          >
            {blockedEdge ? "Clear Roadblock" : "Simulate Roadblock"}
          </button>
        </div>
        <p className="text-xs text-slate-500">Shipper ID: {shipperId}</p>
        <p className="mt-1 text-sm text-slate-600">
          Post your load for a planned trip. Drivers can accept requests that fit their route and remaining capacity.
        </p>
      </div>

      {blockedEdge && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
          Active Roadblock: <strong>{blockedEdge[0]} ↔ {blockedEdge[1]}</strong>
        </div>
      )}

      {error && (
        <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Pickup stop</label>
            <select
              value={start}
              onChange={(event) => {
                const nextStart = event.target.value;
                setStart(nextStart);
                if (nextStart === end) {
                  setEnd(nodes.find((node) => node !== nextStart) || "");
                }
              }}
              className="w-full p-2 border rounded-lg text-slate-900"
              required
            >
              {nodes.map((node) => <option key={node} value={node}>{node}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Drop-off stop</label>
            <select
              value={end}
              onChange={(event) => setEnd(event.target.value)}
              className="w-full p-2 border rounded-lg text-slate-900"
              required
            >
              {nodes.filter((node) => node !== start).map((node) => (
                <option key={node} value={node}>{node}</option>
              ))}
            </select>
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
        <div>
          <h3 className="text-sm font-bold uppercase tracking-wide text-slate-700">
            Your shipment requests ({requests.length})
          </h3>
          {loadingRequests && <p className="mt-1 text-xs text-slate-500">Loading requests...</p>}
        </div>
        <div className="space-y-2">
          {requests.map((request) => (
            <div key={request.request_id} className="flex items-center justify-between gap-3 rounded-xl border p-3">
              <div>
                <p className="text-sm font-semibold text-slate-900">
                  {request.category} · {request.item_description} · {request.weight} kg
                </p>
                <p className="text-xs text-slate-600">
                  {request.request_id} · {request.start} → {request.end} · {request.departure_date}
                </p>
                <p className="text-xs capitalize text-slate-500">
                  {request.status.replace("_", " ")}
                </p>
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
          {!loadingRequests && requests.length === 0 && (
            <p className="text-sm text-slate-500">You haven&apos;t posted any shipments yet.</p>
          )}
        </div>
      </section>

      {result && (
        <section className="p-4 bg-slate-50 border rounded-xl space-y-3">
          <div className="text-sm text-slate-800">
            <p className={`font-semibold ${result.request.status === "pending" ? "text-amber-700" : "text-emerald-700"}`}>
              Request {result.request.request_id}: {result.request.status.replace("_", " ")}
              {result.request.status === "accepted" && result.assigned_trip
                ? ` by ${result.assigned_trip.driver_id}.`
                : "."}
            </p>
            <p className="mt-1">
              {result.request.category} · {result.request.item_description} · {result.request.weight} kg:
              {" "}{result.request.start} → {result.request.end} on {result.request.departure_date}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Shipper ID: {result.request.shipper_id}
            </p>
            {result.assigned_trip && (
              <p className="mt-1 text-xs text-slate-600">
                Trip route: {result.assigned_trip.route.join(" → ")}
              </p>
            )}
          </div>
          {result.request.status !== "delivered" && result.request.status !== "cancelled" && (
            <button
              type="button"
              onClick={refreshRequestStatus}
              disabled={refreshingStatus}
              className="px-3 py-1.5 bg-white border rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-60"
            >
              {refreshingStatus ? "Checking..." : "Refresh request status"}
            </button>
          )}

          <div className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wide text-slate-600">
              Matching planned trips ({result.matching_trips.length})
            </h3>
            {result.matching_trips.length > 0 ? result.matching_trips.map((trip) => (
              <div key={trip.trip_id} className="p-3 bg-white border rounded-lg text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900">{trip.driver_id} · {trip.departure_date}</span>
                  <span className={trip.can_accept ? "text-emerald-700 font-semibold" : "text-amber-700 font-semibold"}>
                    {trip.can_accept ? "Capacity available" : "Not enough capacity"}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-600">{trip.route.join(" → ")}</p>
                <p className="mt-1 text-xs text-slate-600">
                  {trip.request_capacity} kg available on this load&apos;s route segment
                </p>
              </div>
            )) : (
              <p className="text-sm text-slate-600">
                No driver has published a matching trip yet. Your request is posted and can match when a trip is published.
              </p>
            )}
          </div>

          <div className="pt-3">
            <span className="font-semibold block mb-2">
              {result.matching_trips.length > 0 || result.assigned_trip
                ? "Live Truck Route Map (Actual Roads):"
                : "Requested Route Map (Actual Roads):"}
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
        </section>
      )}
    </div>
  );
}
