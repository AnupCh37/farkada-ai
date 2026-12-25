"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { apiFetch } from "@/lib/api";
import { subscribeToDataChanges } from "@/lib/events";
import type { LiveUpdatesStatus } from "@/lib/events";
import SearchableStopInput from "@/components/SearchableStopInput";
import type { CorridorCoordinates } from "@/lib/locations";

const CorridorMap = dynamic(() => import("@/components/CorridorMap"), {
  ssr: false,
  loading: () => (
    <div className="h-96 w-full animate-pulse rounded-xl bg-slate-100" />
  ),
});

const EMPTY_ROUTE: string[] = [];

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
  onboard_weight: number;
  booked_weight: number;
  max_weight: number;
  remaining_capacity: number;
  status: "planned" | "active" | "completed" | "cancelled";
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
  const [coordinates, setCoordinates] = useState<CorridorCoordinates>({});
  const [trips, setTrips] = useState<Trip[]>([]);
  const [selectedDriverId, setSelectedDriverId] = useState("");
  const [tripTab, setTripTab] = useState<TripTab>("current");
  const [start, setStart] = useState("Malekhu");
  const [end, setEnd] = useState("Kalimati");
  const [routeHubSelectionMode, setRouteHubSelectionMode] = useState<"start" | "end">("start");
  const [departureDate, setDepartureDate] = useState(localDateString(1));
  const [loading, setLoading] = useState(true);
  const [savingTrip, setSavingTrip] = useState(false);
  const [liveUpdatesStatus, setLiveUpdatesStatus] = useState<LiveUpdatesStatus>("connecting");
  const [liveUpdatesMessage, setLiveUpdatesMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function refreshTrips() {
    const data = await apiFetch("/api/trips");
    setTrips(data);
  }

  const refreshDashboard = useCallback(async () => {
    setError(null);
    try {
      const data = await apiFetch("/api/trips");
      setTrips(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh trip data.");
    }
  }, []);

  useEffect(() => {
    Promise.all([
      apiFetch("/api/drivers"),
      apiFetch("/api/corridor"),
      apiFetch("/api/trips"),
    ])
      .then(([driverData, corridorData, tripData]) => {
        setDrivers(driverData);
        setNodes(corridorData.nodes || []);
        setCoordinates(corridorData.coordinates || {});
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

  const selectRouteHub = useCallback((node: string) => {
    if (routeHubSelectionMode === "start") {
      const previousStart = start;
      setStart(node);
      if (node === end) setEnd(previousStart);
    } else {
      const previousEnd = end;
      setEnd(node);
      if (node === start) setStart(previousEnd);
    }
  }, [end, routeHubSelectionMode, start]);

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
      await apiFetch("/api/trips", {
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
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not publish trip.");
    } finally {
      setSavingTrip(false);
    }
  }

  const driverTrips = trips.filter((trip) => trip.driver_id === selectedDriverId);
  const tripsByTab: Record<TripTab, Trip[]> = {
    current: driverTrips.filter((trip) => trip.status === "planned" || trip.status === "active"),
    past: driverTrips.filter((trip) => trip.status === "completed"),
    cancelled: driverTrips.filter((trip) => trip.status === "cancelled"),
  };
  const visibleTrips = tripsByTab[tripTab];

  if (loading) {
    return <p className="text-center text-slate-600 py-8">Loading driver data...</p>;
  }

  if (drivers.length === 0) {
    return <p className="text-center text-red-600 py-8">No drivers found.</p>;
  }

  return (
    <div data-theme="driver" className="max-w-2xl mx-auto p-6 bg-white rounded-2xl shadow-md border space-y-6">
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
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm font-medium text-slate-700">
              Choose a hub on the map for the selected route point.
            </p>
            <div className="inline-flex rounded-lg border border-slate-200 p-1" role="group" aria-label="Select route point">
              {(["start", "end"] as const).map((endpoint) => (
                <button
                  key={endpoint}
                  type="button"
                  aria-pressed={routeHubSelectionMode === endpoint}
                  onClick={() => setRouteHubSelectionMode(endpoint)}
                  className={`rounded-md px-3 py-1.5 text-sm font-semibold capitalize ${
                    routeHubSelectionMode === endpoint
                      ? "bg-slate-900 text-white"
                      : "text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  {endpoint} hub
                </button>
              ))}
            </div>
          </div>
          <CorridorMap
            coordinates={coordinates}
            route={EMPTY_ROUTE}
            blockedEdge={null}
            pickupLocation={null}
            dropoffLocation={null}
            pickupCorridor={null}
            dropoffCorridor={null}
            pickupRoadCorridor={null}
            dropoffRoadCorridor={null}
            showCorridorRoute={false}
            selectionMode="none"
            hubSelectionMode={routeHubSelectionMode}
            selectedStart={start}
            selectedEnd={end}
            onHubSelect={selectRouteHub}
          />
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
          {visibleTrips.length > 0 ? visibleTrips.map((trip) => {
            const fullness = trip.max_weight > 0
              ? Math.min(100, Math.max(0, Math.round((trip.onboard_weight / trip.max_weight) * 100)))
              : 0;
            const barColor = fullness >= 90
              ? "bg-rose-600"
              : fullness >= 75
                ? "bg-amber-500"
                : "bg-emerald-500";

            return (
              <Link
                key={trip.trip_id}
                href={`/trips/${encodeURIComponent(trip.trip_id)}`}
                className="block w-full rounded-xl border border-slate-200 p-3 text-left transition hover:border-emerald-500 hover:bg-emerald-50 focus-visible:outline-2 focus-visible:outline-emerald-700"
              >
                <span className="flex items-center justify-between gap-3">
                  <span className="font-semibold text-sm text-slate-900">
                    {trip.departure_date} · {trip.start} to {trip.end}
                  </span>
                  <span className="text-xs font-semibold capitalize text-slate-600">{trip.status}</span>
                </span>
                <span className="mt-1 block text-xs text-slate-500">
                  On truck: {trip.onboard_weight} kg · Reserved peak: {trip.booked_weight} / {trip.max_weight} kg
                </span>
                <span
                  className="mt-2 block h-2 overflow-hidden rounded-full bg-slate-200"
                  role="progressbar"
                  aria-label="Truck weight capacity used"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={fullness}
                  aria-valuetext={`${trip.onboard_weight} of ${trip.max_weight} kg on truck`}
                >
                  <span
                    className={`block h-full rounded-full transition-[width] duration-300 ${barColor}`}
                    style={{ width: `${fullness}%` }}
                  />
                </span>
                <span className="mt-2 block text-xs font-semibold text-emerald-800">
                  View trip map and details →
                </span>
              </Link>
            );
          }) : (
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

    </div>
  );
}
