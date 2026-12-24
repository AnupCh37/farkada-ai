"use client";

import { FormEvent, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";

interface Driver {
  driver_id: string;
  current_weight: number;
  max_weight: number;
  start: string;
  end: string;
  name?: string;
  vehicle_id?: string;
}

interface Trip {
  trip_id: string;
  driver_id: string;
  start: string;
  end: string;
  route: string[];
  departure_date: string;
  booked_weight: number;
  max_weight: number;
  remaining_capacity: number;
  status: "planned" | "active" | "completed" | "cancelled";
}

interface TransportRequest {
  request_id: string;
  shipper_name: string;
  shipper_id: string;
  start: string;
  end: string;
  weight: number;
  category: string;
  item_description: string;
  departure_date: string;
  status: "pending" | "accepted" | "in_transit" | "delivered" | "cancelled";
  can_accept: boolean;
}

interface DriverPanelProps {
  preferredDriverId: string | null;
}

function localDateString(dayOffset = 0) {
  const date = new Date();
  date.setDate(date.getDate() + dayOffset);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export default function DriverPanel({ preferredDriverId }: DriverPanelProps) {
  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [nodes, setNodes] = useState<string[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [requests, setRequests] = useState<TransportRequest[]>([]);
  const [selectedDriverId, setSelectedDriverId] = useState("");
  const [selectedTripId, setSelectedTripId] = useState("");
  const [start, setStart] = useState("Malekhu");
  const [end, setEnd] = useState("Kalimati");
  const [departureDate, setDepartureDate] = useState(localDateString(1));
  const [loading, setLoading] = useState(true);
  const [savingTrip, setSavingTrip] = useState(false);
  const [updatingTrip, setUpdatingTrip] = useState(false);
  const [acceptingId, setAcceptingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function refreshTrips() {
    const data = await apiFetch("/api/trips");
    setTrips(data);
  }

  async function refreshRequests(tripId: string) {
    const data = await apiFetch(`/api/trips/${tripId}/requests`);
    setRequests(data);
  }

  useEffect(() => {
    Promise.all([
      apiFetch("/api/drivers"),
      apiFetch("/api/corridor"),
      apiFetch("/api/trips"),
    ])
      .then(([driverData, corridorData, tripData]) => {
        setDrivers(driverData);
        setNodes(corridorData.nodes || []);
        setTrips(tripData);
        if (driverData.length > 0) {
          const preferredDriver = driverData.find(
            (driver: Driver) => driver.driver_id === preferredDriverId
          );
          setSelectedDriverId(preferredDriver?.driver_id || driverData[0].driver_id);
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Could not load driver data."))
      .finally(() => setLoading(false));
  }, [preferredDriverId]);

  async function publishTrip(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSavingTrip(true);
    try {
      const trip = await apiFetch("/api/trips", {
        method: "POST",
        body: JSON.stringify({
          driver_id: selectedDriverId,
          start,
          end,
          departure_date: departureDate,
        }),
      });
      await refreshTrips();
      setSelectedTripId(trip.trip_id);
      await refreshRequests(trip.trip_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not publish trip.");
    } finally {
      setSavingTrip(false);
    }
  }

  async function acceptRequest(requestId: string) {
    if (!selectedTripId) return;
    setError(null);
    setAcceptingId(requestId);
    try {
      await apiFetch(`/api/trips/${selectedTripId}/requests/${requestId}/accept`, {
        method: "POST",
      });
      await Promise.all([refreshTrips(), refreshRequests(selectedTripId)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not accept request.");
    } finally {
      setAcceptingId(null);
    }
  }

  async function updateTripStatus(action: "start" | "complete" | "cancel") {
    if (!selectedTripId) return;
    setError(null);
    setUpdatingTrip(true);
    try {
      await apiFetch(`/api/trips/${selectedTripId}/${action}`, { method: "POST" });
      await Promise.all([refreshTrips(), refreshRequests(selectedTripId)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not ${action} trip.`);
    } finally {
      setUpdatingTrip(false);
    }
  }

  const driverTrips = trips.filter((trip) => trip.driver_id === selectedDriverId);
  const selectedTrip = driverTrips.find((trip) => trip.trip_id === selectedTripId);
  const usedPct = selectedTrip
    ? Math.min(100, Math.round((selectedTrip.booked_weight / selectedTrip.max_weight) * 100))
    : 0;

  if (loading) {
    return <p className="text-center text-slate-600 py-8">Loading driver data...</p>;
  }

  if (drivers.length === 0) {
    return <p className="text-center text-red-600 py-8">No drivers found.</p>;
  }

  return (
    <div className="max-w-2xl mx-auto p-6 bg-white rounded-2xl shadow-md border space-y-6">
      <div>
        <h2 className="text-xl font-bold text-slate-900">Driver Backhaul Dashboard</h2>
        <p className="mt-1 text-sm text-slate-600">
          Publish your planned route, then choose shipper loads that fit your trip and truck.
        </p>
      </div>

      {error && (
        <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
          {error}
        </div>
      )}

      <form onSubmit={publishTrip} className="p-4 bg-slate-50 border rounded-xl space-y-4">
        <h3 className="font-bold text-slate-800">Publish a planned trip</h3>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Route starts at</label>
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
            <label className="block text-sm font-medium text-slate-700 mb-1">Route ends at</label>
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
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Departure date</label>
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
          disabled={savingTrip || !selectedDriverId || start === end}
          className="w-full py-2.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white font-semibold rounded-lg transition"
        >
          {savingTrip ? "Publishing trip..." : "Publish planned trip"}
        </button>
      </form>

      <section className="space-y-3">
        <div>
          <h3 className="text-sm font-bold text-slate-700 uppercase tracking-wide">Published trips</h3>
          <p className="text-xs text-slate-500">Select a trip to review and accept requests for it.</p>
        </div>
        {driverTrips.length > 0 ? (
          <select
            value={selectedTripId}
            onChange={async (event) => {
              const tripId = event.target.value;
              setSelectedTripId(tripId);
              setRequests([]);
              setError(null);
              if (tripId) {
                try {
                  await refreshRequests(tripId);
                } catch (err) {
                  setError(err instanceof Error ? err.message : "Could not load trip requests.");
                }
              }
            }}
            className="w-full p-2 border rounded-lg text-sm text-slate-900"
          >
            <option value="">Choose a trip</option>
            {driverTrips.map((trip) => (
              <option key={trip.trip_id} value={trip.trip_id}>
                {trip.departure_date} · {trip.start} to {trip.end} · {trip.status}
              </option>
            ))}
          </select>
        ) : (
          <p className="text-sm text-slate-600">No trips published yet for this driver.</p>
        )}
      </section>

      {selectedTrip && (
        <>
          <section className="p-4 bg-slate-50 border rounded-xl space-y-3">
            <div className="flex justify-between gap-3 text-sm">
              <span className="font-semibold text-slate-700">Trip route · {selectedTrip.departure_date}</span>
              <span className="font-semibold capitalize text-slate-900">{selectedTrip.status}</span>
            </div>
            <p className="font-mono text-xs text-slate-700">{selectedTrip.route.join(" → ")}</p>
            <div>
              <div className="flex justify-between text-xs text-slate-600 mb-1">
                <span>Payload: {selectedTrip.booked_weight} / {selectedTrip.max_weight} kg ({usedPct}%)</span>
                <span className="font-semibold text-emerald-700">{selectedTrip.remaining_capacity} kg available</span>
              </div>
              <div className="w-full h-3 bg-slate-200 rounded-full overflow-hidden">
                <div className="h-full bg-emerald-600 transition-all" style={{ width: `${usedPct}%` }} />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {selectedTrip.status === "planned" && (
                <>
                  <button
                    type="button"
                    onClick={() => updateTripStatus("start")}
                    disabled={updatingTrip}
                    className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                  >
                    {updatingTrip ? "Updating..." : "Start trip"}
                  </button>
                  <button
                    type="button"
                    onClick={() => updateTripStatus("cancel")}
                    disabled={updatingTrip}
                    className="rounded-lg border border-red-200 px-3 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
                  >
                    Cancel trip
                  </button>
                </>
              )}
              {selectedTrip.status === "active" && (
                <button
                  type="button"
                  onClick={() => updateTripStatus("complete")}
                  disabled={updatingTrip}
                  className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                >
                  {updatingTrip ? "Updating..." : "Complete trip"}
                </button>
              )}
            </div>
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-bold text-slate-700 uppercase tracking-wide">
              Requests along this route ({requests.length})
            </h3>
            <div className="space-y-2">
              {requests.map((request) => (
                <div key={request.request_id} className="flex items-center justify-between gap-3 p-3 rounded-xl border">
                  <div>
                    <p className="font-semibold text-sm text-slate-900">
                      {request.category} · {request.item_description} · {request.weight} kg
                    </p>
                    <p className="text-xs text-slate-600">
                      {request.shipper_name} ({request.shipper_id}) · {request.request_id} · {request.start} → {request.end}
                    </p>
                    <p className="text-xs text-slate-500">{request.departure_date}</p>
                  </div>
                  {request.status !== "pending" ? (
                    <span className="shrink-0 text-xs font-semibold capitalize text-emerald-700">
                      {request.status.replace("_", " ")}
                    </span>
                  ) : (
                    <button
                      onClick={() => acceptRequest(request.request_id)}
                      disabled={!request.can_accept || acceptingId !== null}
                      className="shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      {acceptingId === request.request_id
                        ? "Accepting..."
                        : request.can_accept
                          ? "Accept load"
                          : "Capacity full"}
                    </button>
                  )}
                </div>
              ))}
              {requests.length === 0 && (
                <p className="text-sm text-slate-500 text-center py-4">
                  No shipper requests match this trip&apos;s route and date yet.
                </p>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
