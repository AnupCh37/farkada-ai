"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { apiFetch } from "@/lib/api";
import { subscribeToDataChanges } from "@/lib/events";
import type { LiveUpdatesStatus } from "@/lib/events";
import { useLanguage } from "@/components/LanguageProvider";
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
  const { t } = useLanguage();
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
    return <p className="text-center text-slate-600 py-8">{t("Loading driver data...", "चालकको विवरण लोड हुँदैछ...")}</p>;
  }

  if (drivers.length === 0) {
    return <p className="text-center text-red-600 py-8">{t("No drivers found.", "चालक भेटिएन।")}</p>;
  }

  return (
    <div data-theme="driver" className="max-w-7xl mx-auto p-6 bg-white rounded-2xl shadow-md border space-y-6">
      <div>
        <h2 className="text-xl font-bold text-slate-900">{t("Driver Backhaul Dashboard", "चालकको फर्कने-यात्रा ड्यासबोर्ड")}</h2>
        <p className="mt-1 text-sm text-slate-600">
          {t("Publish your planned route, then choose shipper loads that fit your trip and truck.", "आफ्नो योजनाबद्ध मार्ग प्रकाशित गर्नुहोस्, त्यसपछि यात्रा र ट्रकमा मिल्ने सामान छान्नुहोस्।")}
        </p>
        <p className="mt-1 text-xs text-slate-500" role="status" aria-live="polite">
          {liveUpdatesStatus === "connected"
            ? t("Live updates connected.", "लाइभ अपडेटहरू जोडिएका छन्।")
            : liveUpdatesStatus === "paused"
              ? t("Live updates paused while this tab is hidden.", "यो ट्याब लुकाइएको बेला लाइभ अपडेट रोकिएका छन्।")
              : liveUpdatesStatus === "connecting"
                ? t("Connecting to live updates...", "लाइभ अपडेटमा जोडिँदैछ...")
                : t("Reconnecting to live updates...", "लाइभ अपडेटमा पुनः जोडिँदैछ...")}
          {liveUpdatesMessage ? ` ${liveUpdatesMessage}` : ""}
        </p>
      </div>

      {error && (
        <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
          {error}
        </div>
      )}

      <form onSubmit={publishTrip} className="p-4 bg-slate-50 border rounded-xl space-y-4">
        <h3 className="font-bold text-slate-800">{t("Publish a planned trip", "योजनाबद्ध यात्रा प्रकाशित गर्नुहोस्")}</h3>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="driver-route-start" className="block text-sm font-medium text-slate-700 mb-1">{t("Route starts at", "मार्ग सुरु हुने स्थान")}</label>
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
            <label htmlFor="driver-route-end" className="block text-sm font-medium text-slate-700 mb-1">{t("Route ends at", "मार्ग समाप्त हुने स्थान")}</label>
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
              {t("Choose a hub on the map for the selected route point.", "छानिएको मार्ग बिन्दुका लागि नक्सामा केन्द्र छान्नुहोस्।")}
            </p>
            <div className="inline-flex rounded-lg border border-slate-200 p-1" role="group" aria-label={t("Select route point", "मार्ग बिन्दु छान्नुहोस्")}>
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
                  {endpoint === "start" ? t("Start hub", "सुरुवाती केन्द्र") : t("End hub", "अन्तिम केन्द्र")}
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
          <label className="block text-sm font-medium text-slate-700 mb-1">{t("Departure date", "प्रस्थान मिति")}</label>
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
          {savingTrip ? t("Publishing trip...", "यात्रा प्रकाशित हुँदैछ...") : t("Publish planned trip", "योजनाबद्ध यात्रा प्रकाशित गर्नुहोस्")}
        </button>
      </form>

      <section className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-700 uppercase tracking-wide">{t("Published trips", "प्रकाशित यात्राहरू")}</h3>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2" role="tablist" aria-label={t("Trip history", "यात्रा इतिहास")}>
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
              {tab === "current" ? t("Current", "हालका") : tab === "past" ? t("Past", "विगतका") : t("Cancelled", "रद्द गरिएका")} <span className="opacity-75">({tripsByTab[tab].length})</span>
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
                  <span className="text-xs font-semibold capitalize text-slate-600">
                    {trip.status === "planned" ? t("Planned", "योजनाबद्ध") : trip.status === "active" ? t("Active", "सञ्चालनमा") : trip.status === "completed" ? t("Completed", "सम्पन्न") : t("Cancelled", "रद्द")}
                  </span>
                </span>
                <span className="mt-1 block text-xs text-slate-500">
                  {t("On truck", "ट्रकमा")}: {trip.onboard_weight} kg · {t("Reserved peak", "अधिकतम आरक्षित भार")}: {trip.booked_weight} / {trip.max_weight} kg
                </span>
                <span
                  className="mt-2 block h-2 overflow-hidden rounded-full bg-slate-200"
                  role="progressbar"
                  aria-label={t("Truck weight capacity used", "ट्रकको भार क्षमता प्रयोग")}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={fullness}
                  aria-valuetext={t(`${trip.onboard_weight} of ${trip.max_weight} kg on truck`, `ट्रकमा ${trip.max_weight} केजीमध्ये ${trip.onboard_weight} केजी`)}
                >
                  <span
                    className={`block h-full rounded-full transition-[width] duration-300 ${barColor}`}
                    style={{ width: `${fullness}%` }}
                  />
                </span>
                <span className="mt-2 block text-xs font-semibold text-emerald-800">
                  {t("View trip map and details →", "यात्राको नक्सा र विवरण हेर्नुहोस् →")}
                </span>
              </Link>
            );
          }) : (
            <p className="rounded-lg bg-slate-50 px-3 py-4 text-center text-sm text-slate-500">
              {tripTab === "current"
                ? t("No current or planned trips.", "हालका वा योजनाबद्ध यात्रा छैनन्।")
                : tripTab === "past"
                  ? t("No completed trips yet.", "अहिलेसम्म कुनै यात्रा सम्पन्न भएको छैन।")
                  : t("No cancelled trips.", "रद्द गरिएका यात्रा छैनन्।")}
            </p>
          )}
        </div>
      </section>

    </div>
  );
}
