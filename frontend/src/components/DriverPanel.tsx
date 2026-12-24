"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { subscribeToDataChanges } from "@/lib/events";
import type { LiveUpdatesStatus } from "@/lib/events";
import SearchableStopInput from "@/components/SearchableStopInput";
import type { MapLocation } from "@/lib/locations";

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
  start_location: MapLocation | null;
  end_location: MapLocation | null;
  weight: number;
  category: string;
  item_description: string;
  departure_date: string;
  status: "pending" | "accepted" | "in_transit" | "delivered" | "cancelled";
  trip_id: string | null;
  picked_up_at: string | null;
  delivered_at: string | null;
  can_accept: boolean;
}

interface DriverPanelProps {
  preferredDriverId: string | null;
}

type TripTab = "current" | "past" | "cancelled";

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
  const [tripTab, setTripTab] = useState<TripTab>("current");
  const [start, setStart] = useState("Malekhu");
  const [end, setEnd] = useState("Kalimati");
  const [departureDate, setDepartureDate] = useState(localDateString(1));
  const [loading, setLoading] = useState(true);
  const [loadingTripRequests, setLoadingTripRequests] = useState(false);
  const [savingTrip, setSavingTrip] = useState(false);
  const [updatingTrip, setUpdatingTrip] = useState(false);
  const [processingRequestId, setProcessingRequestId] = useState<string | null>(null);
  const [liveUpdatesStatus, setLiveUpdatesStatus] = useState<LiveUpdatesStatus>("connecting");
  const [liveUpdatesMessage, setLiveUpdatesMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function refreshTrips() {
    const data = await apiFetch("/api/trips");
    setTrips(data);
  }

  async function refreshRequests(tripId: string) {
    const data = await apiFetch(`/api/trips/${tripId}/requests`);
    setRequests(data);
  }

  async function selectTrip(tripId: string) {
    setSelectedTripId(tripId);
    setRequests([]);
    setError(null);
    setLoadingTripRequests(true);
    try {
      await refreshRequests(tripId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load trip requests.");
    } finally {
      setLoadingTripRequests(false);
    }
  }

  const refreshDashboard = useCallback(async () => {
    setError(null);
    setLoadingTripRequests(Boolean(selectedTripId));
    try {
      const data = await apiFetch("/api/trips");
      setTrips(data);
      if (selectedTripId) {
        await refreshRequests(selectedTripId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh trip data.");
    } finally {
      setLoadingTripRequests(false);
    }
  }, [selectedTripId]);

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

  useEffect(
    () =>
      subscribeToDataChanges(refreshDashboard, (status, message) => {
        setLiveUpdatesStatus(status);
        setLiveUpdatesMessage(message || null);
      }),
    [refreshDashboard]
  );

  async function publishTrip(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!nodes.includes(start) || !nodes.includes(end)) {
      setError("Choose route start and end stops from the suggestions.");
      return;
    }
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
      setTripTab("current");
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
    setProcessingRequestId(requestId);
    try {
      await apiFetch(`/api/trips/${selectedTripId}/requests/${requestId}/accept`, {
        method: "POST",
      });
      await Promise.all([refreshTrips(), refreshRequests(selectedTripId)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not accept request.");
    } finally {
      setProcessingRequestId(null);
    }
  }

  async function updateRequestProgress(requestId: string, action: "pickup" | "deliver") {
    if (!selectedTripId) return;
    setError(null);
    setProcessingRequestId(requestId);
    try {
      await apiFetch(`/api/trips/${selectedTripId}/requests/${requestId}/${action}`, {
        method: "POST",
      });
      await Promise.all([refreshTrips(), refreshRequests(selectedTripId)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not mark shipment ${action}.`);
    } finally {
      setProcessingRequestId(null);
    }
  }

  async function updateTripStatus(action: "start" | "complete" | "cancel") {
    if (!selectedTripId) return;
    const confirmations = {
      start: "Start this trip? The trip will become active. Mark each assigned shipment picked up separately when collected.",
      complete: "Complete this trip? This action is only available after every assigned shipment is marked delivered.",
      cancel: "Cancel this planned trip? Accepted shipments will be returned to pending.",
    };
    if (!window.confirm(confirmations[action])) return;
    setError(null);
    setUpdatingTrip(true);
    try {
      await apiFetch(`/api/trips/${selectedTripId}/${action}`, { method: "POST" });
      await Promise.all([refreshTrips(), refreshRequests(selectedTripId)]);
      if (action === "complete") setTripTab("past");
      if (action === "cancel") setTripTab("cancelled");
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not ${action} trip.`);
    } finally {
      setUpdatingTrip(false);
    }
  }

  const driverTrips = trips.filter((trip) => trip.driver_id === selectedDriverId);
  const tripsByTab: Record<TripTab, Trip[]> = {
    current: driverTrips.filter((trip) => trip.status === "planned" || trip.status === "active"),
    past: driverTrips.filter((trip) => trip.status === "completed"),
    cancelled: driverTrips.filter((trip) => trip.status === "cancelled"),
  };
  const visibleTrips = tripsByTab[tripTab];
  const selectedTrip = visibleTrips.find((trip) => trip.trip_id === selectedTripId);
  const outstandingDeliveries = selectedTrip
    ? requests.filter(
        (request) =>
          request.trip_id === selectedTrip.trip_id && request.status !== "delivered"
      ).length
    : 0;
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

      {error && (
        <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
          {error}
        </div>
      )}

      <form onSubmit={publishTrip} className="p-4 bg-slate-50 border rounded-xl space-y-4">
        <h3 className="font-bold text-slate-800">Publish a planned trip</h3>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="driver-route-start" className="block text-sm font-medium text-slate-700 mb-1">Route starts at</label>
            <SearchableStopInput
              id="driver-route-start"
              listId="driver-route-start-options"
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
            <label htmlFor="driver-route-end" className="block text-sm font-medium text-slate-700 mb-1">Route ends at</label>
            <SearchableStopInput
              id="driver-route-end"
              listId="driver-route-end-options"
              stops={nodes.filter((node) => node !== start)}
              value={end}
              onChange={setEnd}
            />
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
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-700 uppercase tracking-wide">Published trips</h3>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2" role="tablist" aria-label="Trip history">
          {(["current", "past", "cancelled"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={tripTab === tab}
              onClick={() => setTripTab(tab)}
              className={`rounded-lg border px-3 py-2 text-sm font-semibold capitalize ${
                tripTab === tab
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200 text-slate-600 hover:bg-slate-50"
              }`}
            >
              {tab} <span className="opacity-75">({tripsByTab[tab].length})</span>
            </button>
          ))}
        </div>
        <div role="tabpanel" className="space-y-2">
          {visibleTrips.length > 0 ? visibleTrips.map((trip) => (
            <button
              key={trip.trip_id}
              type="button"
              aria-pressed={selectedTripId === trip.trip_id}
              onClick={() => selectTrip(trip.trip_id)}
              className={`w-full rounded-xl border p-3 text-left transition ${
                selectedTripId === trip.trip_id
                  ? "border-emerald-600 bg-emerald-50"
                  : "border-slate-200 hover:bg-slate-50"
              }`}
            >
              <span className="flex items-center justify-between gap-3">
                <span className="font-semibold text-sm text-slate-900">
                  {trip.departure_date} · {trip.start} to {trip.end}
                </span>
                <span className="text-xs font-semibold capitalize text-slate-600">{trip.status}</span>
              </span>
              <span className="mt-1 block text-xs text-slate-500">
                Capacity: {trip.booked_weight} / {trip.max_weight} kg
              </span>
            </button>
          )) : (
            <p className="rounded-lg bg-slate-50 px-3 py-4 text-center text-sm text-slate-500">
              {tripTab === "current"
                ? "No current or planned trips."
                : tripTab === "past"
                  ? "No completed trips yet."
                  : "No cancelled trips."}
            </p>
          )}
        </div>
      </section>

      {selectedTrip && (
        <>
          <section className="p-4 bg-slate-50 border rounded-xl space-y-3">
            <div className="flex justify-between gap-3 text-sm">
              <span className="font-semibold text-slate-700">
                {selectedTrip.start} → {selectedTrip.end} · {selectedTrip.departure_date}
              </span>
              <span className="font-semibold capitalize text-slate-900">{selectedTrip.status}</span>
            </div>
            <details className="rounded-lg border border-slate-200 bg-white px-3 py-2">
              <summary className="cursor-pointer text-xs font-semibold text-slate-600">
                More trip details
              </summary>
              <div className="mt-2 space-y-2">
                <p className="font-mono text-xs text-slate-700">{selectedTrip.trip_id}</p>
                <p className="font-mono text-xs text-slate-700">{selectedTrip.route.join(" → ")}</p>
                <p className="text-xs text-slate-500">
                  Starting locks the load list. During the trip, mark each shipment picked up and delivered separately.
                </p>
                <div>
                  <div className="flex justify-between text-xs text-slate-600 mb-1">
                    <span>Payload: {selectedTrip.booked_weight} / {selectedTrip.max_weight} kg ({usedPct}%)</span>
                    <span className="font-semibold text-emerald-700">{selectedTrip.remaining_capacity} kg available</span>
                  </div>
                  <div className="w-full h-3 bg-slate-200 rounded-full overflow-hidden">
                    <div className="h-full bg-emerald-600 transition-all" style={{ width: `${usedPct}%` }} />
                  </div>
                </div>
              </div>
            </details>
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
                <>
                  <button
                    type="button"
                    onClick={() => updateTripStatus("complete")}
                    disabled={updatingTrip || loadingTripRequests || outstandingDeliveries > 0}
                    className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                  >
                    {updatingTrip ? "Updating..." : "Complete trip"}
                  </button>
                  {outstandingDeliveries > 0 && (
                    <p className="basis-full text-xs text-amber-700">
                      Mark all {outstandingDeliveries} assigned shipment(s) delivered before completing the trip.
                    </p>
                  )}
                </>
              )}
            </div>
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-bold text-slate-700 uppercase tracking-wide">
              {selectedTrip.status === "completed" ? "Shipments on this trip" : "Requests along this route"} ({requests.length})
            </h3>
            <div className="space-y-2">
              {loadingTripRequests && (
                <p className="text-center py-4 text-sm text-slate-500">Loading trip shipments...</p>
              )}
              {requests.map((request) => (
                <div key={request.request_id} className="flex items-center justify-between gap-3 p-3 rounded-xl border">
                  <div>
                    <p className="font-semibold text-sm text-slate-900">
                      {request.category} · {request.item_description} · {request.weight} kg
                    </p>
                    <p className="text-xs text-slate-600">
                      {request.start_location?.label || request.start} →{" "}
                      {request.end_location?.label || request.end}
                    </p>
                    {(request.start_location || request.end_location) && (
                      <p className="text-xs text-slate-500">
                        Corridor: {request.start} → {request.end}
                      </p>
                    )}
                    <p className="text-xs capitalize text-slate-500">
                      {request.status === "accepted"
                        ? "Accepted · awaiting pickup"
                        : request.status === "in_transit"
                          ? "Picked up · in transit"
                          : request.status.replace("_", " ")}
                    </p>
                    <details className="mt-1">
                      <summary className="cursor-pointer text-xs text-slate-500">More shipment details</summary>
                      <div className="mt-1 space-y-0.5 text-xs text-slate-500">
                        <p>{request.shipper_name} ({request.shipper_id})</p>
                        <p>Request ID: {request.request_id}</p>
                        <p>Departure: {request.departure_date}</p>
                        {request.picked_up_at && <p>Picked up: {request.picked_up_at}</p>}
                        {request.delivered_at && <p>Delivered: {request.delivered_at}</p>}
                      </div>
                    </details>
                  </div>
                  {request.status === "pending" ? (
                    <button
                      type="button"
                      onClick={() => acceptRequest(request.request_id)}
                      disabled={!request.can_accept || processingRequestId !== null}
                      className="shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      {processingRequestId === request.request_id
                        ? "Accepting..."
                        : request.can_accept
                          ? "Accept load"
                          : "Capacity full"}
                    </button>
                  ) : request.trip_id === selectedTrip.trip_id &&
                    selectedTrip.status === "active" &&
                    request.status === "accepted" ? (
                    <button
                      type="button"
                      onClick={() => updateRequestProgress(request.request_id, "pickup")}
                      disabled={processingRequestId !== null}
                      className="shrink-0 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                    >
                      {processingRequestId === request.request_id ? "Updating..." : "Mark picked up"}
                    </button>
                  ) : request.trip_id === selectedTrip.trip_id &&
                    selectedTrip.status === "active" &&
                    request.status === "in_transit" ? (
                    <button
                      type="button"
                      onClick={() => updateRequestProgress(request.request_id, "deliver")}
                      disabled={processingRequestId !== null}
                      className="shrink-0 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                    >
                      {processingRequestId === request.request_id ? "Updating..." : "Mark delivered"}
                    </button>
                  ) : (
                    <span className="shrink-0 text-xs font-semibold capitalize text-slate-600">
                      {request.status.replace("_", " ")}
                    </span>
                  )}
                </div>
              ))}
              {requests.length === 0 && (
                <p className="text-sm text-slate-500 text-center py-4">
                  {loadingTripRequests
                    ? ""
                    : selectedTrip.status === "cancelled"
                      ? "Accepted shipments were returned to pending when this trip was cancelled."
                      : selectedTrip.status === "completed"
                        ? "No shipments were recorded for this trip."
                        : "No shipper requests match this trip's route and date yet."}
                </p>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
