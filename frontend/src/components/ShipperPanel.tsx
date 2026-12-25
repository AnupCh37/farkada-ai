"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { apiFetch } from "@/lib/api";
import { subscribeToDataChanges } from "@/lib/events";
import type { LiveUpdatesStatus } from "@/lib/events";
import {
  nearestCorridorNodeByRoad,
  searchOpenStreetMapPlaces,
  type CorridorCoordinates,
  type LocationEndpoint,
  type MapLocation,
  type MapSelectionMode,
  type RoadCorridorSelection,
} from "@/lib/locations";

const CorridorMap = dynamic(() => import("@/components/CorridorMap"), {
  ssr: false,
  loading: () => (
    <div className="w-full h-96 rounded-xl bg-slate-100 flex items-center justify-center text-sm text-slate-500">
      Loading map...
    </div>
  ),
});

const EMPTY_ROUTE: string[] = [];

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
  start_location: MapLocation | null;
  end_location: MapLocation | null;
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

interface AIRecommendation {
  trip_id: string;
  driver_id: string;
  departure_date: string;
  route: string[];
  available_capacity_kg: number;
  route_distance_km: number;
  detour_km: number;
  synthetic_match_score_pct: number;
  estimated_trip_hours: number;
  forecast_weekly_loads: number;
  estimated_incremental_cost_npr: number;
  minimum_rate_floor_npr: number;
}

interface AIRecommendationResult {
  model_source: string;
  disclaimer: string;
  cost_assumptions: {
    fuel_price_npr_per_liter: number;
    fuel_efficiency_km_per_liter: number;
    maintenance_npr_per_km: number;
    driver_time_npr_per_hour: number;
    handling_npr_per_load: number;
    default_wait_hours: number;
    rate_margin_pct: number;
  };
  recommendations: AIRecommendation[];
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

function getCurrentDeviceLocation(): Promise<MapLocation> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      reject(new Error("This browser does not support device location."));
      return;
    }

    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const { latitude, longitude } = coords;
        if (
          latitude < 26.3 ||
          latitude > 30.5 ||
          longitude < 80 ||
          longitude > 88.3
        ) {
          reject(new Error("Your current location is outside the supported Nepal map area."));
          return;
        }
        resolve({
          lat: latitude,
          lng: longitude,
          label: `My location (${latitude.toFixed(5)}, ${longitude.toFixed(5)})`,
        });
      },
      (error) => {
        const message =
          error.code === error.PERMISSION_DENIED
            ? "Location permission was denied. Allow location access and try again."
            : error.code === error.POSITION_UNAVAILABLE
              ? "Your device could not determine its current location."
              : "Location lookup timed out. Please try again.";
        reject(new Error(message));
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
    );
  });
}

export default function ShipperPanel({ shipperName, shipperId }: ShipperPanelProps) {
  const [nodes, setNodes] = useState<string[]>([]);
  const [coordinates, setCoordinates] = useState<CorridorCoordinates>({});
  const [requests, setRequests] = useState<TransportRequest[]>([]);
  const [blockedEdge, setBlockedEdge] = useState<string[] | null>(null);
  const [pickupLocation, setPickupLocation] = useState<MapLocation | null>(null);
  const [dropoffLocation, setDropoffLocation] = useState<MapLocation | null>(null);
  const [pickupCorridor, setPickupCorridor] = useState<string | null>(null);
  const [dropoffCorridor, setDropoffCorridor] = useState<string | null>(null);
  const [roadCorridors, setRoadCorridors] = useState<{
    pickup: RoadCorridorSelection | null;
    dropoff: RoadCorridorSelection | null;
  }>({ pickup: null, dropoff: null });
  const [roadCorridorError, setRoadCorridorError] = useState<string | null>(null);
  const [selectionMode, setSelectionMode] = useState<MapSelectionMode>("pickup");
  const [searchText, setSearchText] = useState<Record<LocationEndpoint, string>>({
    pickup: "",
    dropoff: "",
  });
  const [searchResults, setSearchResults] = useState<Record<LocationEndpoint, MapLocation[]>>({
    pickup: [],
    dropoff: [],
  });
  const [searching, setSearching] = useState<Record<LocationEndpoint, boolean>>({
    pickup: false,
    dropoff: false,
  });
  const [locating, setLocating] = useState<Record<LocationEndpoint, boolean>>({
    pickup: false,
    dropoff: false,
  });
  const [searchErrors, setSearchErrors] = useState<Record<LocationEndpoint, string | null>>({
    pickup: null,
    dropoff: null,
  });
  const [weight, setWeight] = useState(300);
  const [category, setCategory] = useState(SHIPMENT_CATEGORIES[0]);
  const [itemDescription, setItemDescription] = useState("");
  const [departureDate, setDepartureDate] = useState(localDateString(1));
  const [result, setResult] = useState<RequestResult | null>(null);
  const [aiRecommendations, setAiRecommendations] = useState<AIRecommendationResult | null>(null);
  const [loadingAiRecommendations, setLoadingAiRecommendations] = useState(false);
  const [aiRecommendationsError, setAiRecommendationsError] = useState<string | null>(null);
  const [shipmentTab, setShipmentTab] = useState<ShipmentTab>("current");
  const [loading, setLoading] = useState(false);
  const [loadingRequests, setLoadingRequests] = useState(true);
  const [liveUpdatesStatus, setLiveUpdatesStatus] = useState<LiveUpdatesStatus>("connecting");
  const [liveUpdatesMessage, setLiveUpdatesMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function refreshRequests() {
    const data = await apiFetch("/api/requests");
    setRequests(data);
  }

  useEffect(() => {
    Promise.all([apiFetch("/api/corridor"), apiFetch("/api/requests")])
      .then(([corridorData, requestData]) => {
        setNodes(corridorData.nodes || []);
        setCoordinates(corridorData.coordinates || {});
        setBlockedEdge(corridorData.blocked_edge || null);
        setRequests(requestData);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Could not load shipper data."))
      .finally(() => setLoadingRequests(false));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setRoadCorridors({ pickup: null, dropoff: null });
    setRoadCorridorError(null);
    if (Object.keys(coordinates).length === 0) return;

    Promise.all([
      pickupLocation
        ? nearestCorridorNodeByRoad(pickupLocation, coordinates)
        : Promise.resolve(null),
      dropoffLocation
        ? nearestCorridorNodeByRoad(dropoffLocation, coordinates)
        : Promise.resolve(null),
    ])
      .then(([pickup, dropoff]) => {
        if (!cancelled) setRoadCorridors({ pickup, dropoff });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setRoadCorridorError(
            err instanceof Error
              ? err.message
              : "Could not find a road-connected corridor hub.",
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [coordinates, dropoffLocation, pickupLocation]);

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

  function setLocation(endpoint: LocationEndpoint, location: MapLocation) {
    const boundedLocation = { ...location, label: location.label.slice(0, 200) };
    if (endpoint === "pickup") {
      setPickupLocation(boundedLocation);
      setPickupCorridor(null);
    } else {
      setDropoffLocation(boundedLocation);
      setDropoffCorridor(null);
    }
    setSearchErrors((current) => ({ ...current, [endpoint]: null }));
    setResult(null);
    setError(null);
  }

  function handleMapLocationSelect(endpoint: LocationEndpoint, location: MapLocation) {
    setLocation(endpoint, location);
    setSearchText((current) => ({ ...current, [endpoint]: location.label }));
    setSearchResults((current) => ({ ...current, [endpoint]: [] }));
  }

  function handleCorridorSelect(node: string) {
    if (selectionMode === "pickup-corridor") {
      setPickupCorridor(node);
      setSelectionMode("pickup");
    } else if (selectionMode === "dropoff-corridor") {
      setDropoffCorridor(node);
      setSelectionMode("dropoff");
    }
    setResult(null);
  }

  async function searchLocation(endpoint: LocationEndpoint) {
    const query = searchText[endpoint].trim();
    if (!query) {
      setSearchErrors((current) => ({
        ...current,
        [endpoint]: "Enter a place or address to search.",
      }));
      return;
    }
    setSelectionMode(endpoint);
    setSearchErrors((current) => ({ ...current, [endpoint]: null }));
    setSearching((current) => ({ ...current, [endpoint]: true }));
    try {
      const results = await searchOpenStreetMapPlaces(query);
      setSearchResults((current) => ({ ...current, [endpoint]: results }));
      if (results.length === 0) {
        setSearchErrors((current) => ({
          ...current,
          [endpoint]: "No places found in Nepal. Try another search.",
        }));
      }
    } catch (err) {
      setSearchErrors((current) => ({
        ...current,
        [endpoint]: err instanceof Error ? err.message : "Could not search for that place.",
      }));
    } finally {
      setSearching((current) => ({ ...current, [endpoint]: false }));
    }
  }

  function selectSearchResult(endpoint: LocationEndpoint, location: MapLocation) {
    setLocation(endpoint, location);
    setSearchText((current) => ({ ...current, [endpoint]: location.label }));
    setSearchResults((current) => ({ ...current, [endpoint]: [] }));
    setSelectionMode(endpoint);
  }

  async function locateCurrentDevice(endpoint: LocationEndpoint) {
    setLocating((current) => ({ ...current, [endpoint]: true }));
    setSearchErrors((current) => ({ ...current, [endpoint]: null }));
    setSelectionMode(endpoint);
    try {
      const location = await getCurrentDeviceLocation();
      setLocation(endpoint, location);
      setSearchText((current) => ({ ...current, [endpoint]: location.label }));
      setSearchResults((current) => ({ ...current, [endpoint]: [] }));
    } catch (err) {
      setSearchErrors((current) => ({
        ...current,
        [endpoint]:
          err instanceof Error ? err.message : "Could not read the device location.",
      }));
    } finally {
      setLocating((current) => ({ ...current, [endpoint]: false }));
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setResult(null);
    setAiRecommendations(null);
    setAiRecommendationsError(null);
    if (!pickupLocation || !dropoffLocation) {
      setError("Choose both a pickup and a drop-off location on the map.");
      return;
    }
    const matchedPickupCorridor = pickupCorridor || roadCorridors.pickup?.node;
    const matchedDropoffCorridor = dropoffCorridor || roadCorridors.dropoff?.node;
    if (!matchedPickupCorridor || !matchedDropoffCorridor) {
      setError(
        roadCorridorError ||
          "Finding the nearest road-connected hub. Please try again in a moment.",
      );
      return;
    }
    if (matchedPickupCorridor === matchedDropoffCorridor) {
      setError(
        "Pickup and drop-off connect to the same corridor stop. Choose a different corridor for one endpoint.",
      );
      return;
    }
    setLoading(true);

    try {
      const data = await apiFetch("/api/requests", {
        method: "POST",
        body: JSON.stringify({
          shipper_name: shipperName,
          start_location: pickupLocation,
          end_location: dropoffLocation,
          pickup_corridor: matchedPickupCorridor,
          dropoff_corridor: matchedDropoffCorridor,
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

  async function getAiRecommendations() {
    if (!result) return;
    setLoadingAiRecommendations(true);
    setAiRecommendations(null);
    setAiRecommendationsError(null);
    try {
      const data = await apiFetch(
        `/api/requests/${encodeURIComponent(result.request.request_id)}/ai-recommendations`,
        { method: "POST" },
      );
      setAiRecommendations(data);
    } catch (err) {
      setAiRecommendationsError(
        err instanceof Error ? err.message : "Could not generate AI recommendations.",
      );
    } finally {
      setLoadingAiRecommendations(false);
    }
  }

  const routePreview =
    result?.assigned_trip?.route ||
    result?.matching_trips[0]?.route ||
    result?.request.route ||
    EMPTY_ROUTE;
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
    <div data-theme="shipper" className="max-w-7xl mx-auto p-6 bg-white rounded-2xl shadow-md border space-y-6">
      <div>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-xl font-bold text-slate-900">Request Backhaul Transport</h2>
        </div>
        <p className="text-xs text-slate-500">Shipper ID: {shipperId}</p>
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

      <section className="space-y-3" aria-label="Shipment route planner">
        <CorridorMap
          coordinates={coordinates}
          route={routePreview}
          blockedEdge={blockedEdge}
          pickupLocation={pickupLocation}
          dropoffLocation={dropoffLocation}
          pickupCorridor={pickupCorridor}
          dropoffCorridor={dropoffCorridor}
          pickupRoadCorridor={roadCorridors.pickup?.node || null}
          dropoffRoadCorridor={roadCorridors.dropoff?.node || null}
          showCorridorRoute={false}
          selectionMode={selectionMode}
          onMapLocationSelect={handleMapLocationSelect}
          onCorridorSelect={handleCorridorSelect}
        />
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
          <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-red-600" />Pickup/drop-off routes</span>
          <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-orange-500" />Off-road pins</span>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {(["pickup", "dropoff"] as const).map((endpoint) => {
            const isPickup = endpoint === "pickup";
            const location = isPickup ? pickupLocation : dropoffLocation;
            const title = isPickup ? "Pickup location" : "Drop-off location";
            const roadCorridor = roadCorridors[endpoint];
            const selectedCorridor = isPickup ? pickupCorridor : dropoffCorridor;
            return (
              <div key={endpoint} className="space-y-2">
                <label
                  htmlFor={`shipper-${endpoint}-search`}
                  className="block text-sm font-medium text-slate-700"
                >
                  {title}
                </label>
                <div className="flex gap-2">
                  <input
                    id={`shipper-${endpoint}-search`}
                    type="search"
                    value={searchText[endpoint]}
                    onFocus={() => setSelectionMode(endpoint)}
                    onChange={(event) => {
                      setSearchText((current) => ({
                        ...current,
                        [endpoint]: event.target.value,
                      }));
                      setSearchErrors((current) => ({ ...current, [endpoint]: null }));
                      setSearchResults((current) => ({ ...current, [endpoint]: [] }));
                      if (isPickup) {
                        setPickupLocation(null);
                        setPickupCorridor(null);
                      } else {
                        setDropoffLocation(null);
                        setDropoffCorridor(null);
                      }
                      setResult(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void searchLocation(endpoint);
                      }
                    }}
                    placeholder={`Search ${title.toLowerCase()}`}
                    className="min-w-0 flex-1 rounded-lg border p-2 text-sm text-slate-900"
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    onClick={() => void searchLocation(endpoint)}
                    disabled={searching[endpoint]}
                    className="rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                  >
                    {searching[endpoint] ? "Searching..." : "Search"}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectionMode(endpoint)}
                  aria-pressed={selectionMode === endpoint}
                  className={`text-xs font-semibold ${
                    selectionMode === endpoint ? "text-red-700" : "text-slate-600"
                  }`}
                >
                  {selectionMode === endpoint
                    ? "Click the map to place this point"
                    : "Choose this point on the map"}
                </button>
                <button
                  type="button"
                  onClick={() => void locateCurrentDevice(endpoint)}
                  disabled={locating[endpoint]}
                  className="ml-3 text-xs font-semibold text-slate-700 underline disabled:opacity-60"
                >
                  {locating[endpoint] ? "Getting location..." : "Use my location"}
                </button>
                {searchErrors[endpoint] && (
                  <p role="alert" className="text-xs text-amber-700">
                    {searchErrors[endpoint]}
                  </p>
                )}
                {searchResults[endpoint].length > 0 && (
                  <ul className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1">
                    {searchResults[endpoint].map((place) => (
                      <li key={`${place.lat},${place.lng},${place.label}`}>
                        <button
                          type="button"
                          onClick={() => selectSearchResult(endpoint, place)}
                          className="w-full rounded px-2 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100"
                        >
                          {place.label}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {location && (
                  <p className="line-clamp-2 text-xs text-slate-600">
                    Selected: {location.label}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-xs text-slate-600">
                    {isPickup ? "Pickup" : "Drop-off"} corridor:{" "}
                    <strong>
                      {selectedCorridor
                        ? `${selectedCorridor} (manual)`
                        : roadCorridor
                          ? `${roadCorridor.node} (${roadCorridor.distanceKm.toFixed(1)} km by road)`
                          : !location
                            ? "select a location"
                          : roadCorridorError
                            ? "road lookup failed"
                            : "finding nearest road hub..."}
                    </strong>
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectionMode(
                        isPickup ? "pickup-corridor" : "dropoff-corridor",
                      )
                    }
                    aria-pressed={
                      selectionMode ===
                      (isPickup ? "pickup-corridor" : "dropoff-corridor")
                    }
                    className="text-xs font-semibold text-slate-700 underline"
                  >
                    Choose on map
                  </button>
                  {selectedCorridor && (
                    <button
                      type="button"
                      onClick={() =>
                        {
                          if (isPickup) {
                            setPickupCorridor(null);
                          } else {
                            setDropoffCorridor(null);
                          }
                          setResult(null);
                        }
                      }
                      className="text-xs font-semibold text-slate-500 underline"
                    >
                      Use nearest
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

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
          disabled={loading || nodes.length === 0 || !pickupLocation || !dropoffLocation}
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
            <Link
              key={request.request_id}
                href={`/shipments/${encodeURIComponent(request.request_id)}`}
                className="block rounded-xl border p-3 transition hover:border-emerald-500 hover:bg-emerald-50 focus-visible:outline-2 focus-visible:outline-emerald-700"
              >
                <p className="text-sm font-semibold text-slate-900">
                  {request.category} · {request.item_description} · {request.weight} kg
                </p>
                <p className="text-xs text-slate-600">
                  {request.start_location?.label || request.start} →{" "}
                  {request.end_location?.label || request.end} · {request.departure_date}
                </p>
                <p className="text-xs capitalize text-slate-500">
                  {request.status === "accepted"
                    ? "Accepted · awaiting pickup"
                    : request.status === "in_transit"
                      ? "Picked up · in transit"
                      : request.status.replace("_", " ")}
                </p>
                <span className="mt-1 block text-xs font-semibold text-emerald-800">
                  View shipment map and details →
                </span>
            </Link>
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
              {result.request.start_location?.label || result.request.start} →{" "}
              {result.request.end_location?.label || result.request.end} ·{" "}
              {result.request.departure_date}
            </p>
            <p className="mt-1 text-xs text-slate-600">
              Corridor: {result.request.start} → {result.request.end}
            </p>
          </div>
          {result.request.status === "pending" && result.matching_trips.length === 0 && (
            <p className="text-xs text-slate-600">No matching planned trip yet.</p>
          )}
          {result.request.status === "pending" && (
            <div className="rounded-lg border border-violet-200 bg-violet-50 p-3 space-y-2">
              <div>
                <h3 className="text-sm font-semibold text-violet-950">
                  Experimental AI recommendations
                </h3>
                <p className="mt-1 text-xs text-violet-900">
                  Optional suggestions using a synthetic demo model. They do not book or dispatch a truck.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void getAiRecommendations()}
                disabled={loadingAiRecommendations}
                className="rounded-lg bg-violet-800 px-3 py-2 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-60"
              >
                {loadingAiRecommendations
                  ? "Generating suggestions..."
                  : "Get AI backhaul suggestions"}
              </button>
              {aiRecommendationsError && (
                <p className="text-xs text-rose-800" role="alert">
                  {aiRecommendationsError}
                </p>
              )}
              {aiRecommendations && (
                <div className="space-y-2">
                  <p className="text-xs text-violet-900">
                    {aiRecommendations.disclaimer}
                  </p>
                  {aiRecommendations.recommendations.length > 0 ? (
                    aiRecommendations.recommendations.map((recommendation) => (
                      <div
                        key={recommendation.trip_id}
                        className="rounded-lg border border-violet-200 bg-white p-3 text-xs text-slate-700"
                      >
                        <p className="font-semibold text-slate-900">
                          {recommendation.driver_id} · {recommendation.departure_date}
                          {" · "}synthetic fit {recommendation.synthetic_match_score_pct}%
                        </p>
                        <p className="mt-1">
                          Estimated route {recommendation.route_distance_km} km · detour{" "}
                          {recommendation.detour_km} km · travel estimate{" "}
                          {recommendation.estimated_trip_hours} hours
                        </p>
                        <p className="mt-1">
                          Simulated lane demand: {recommendation.forecast_weekly_loads} loads/week ·{" "}
                          {recommendation.available_capacity_kg} kg capacity available
                        </p>
                        <p className="mt-1">
                          Illustrative extra cost: NPR{" "}
                          {recommendation.estimated_incremental_cost_npr} · rate floor: NPR{" "}
                          {recommendation.minimum_rate_floor_npr}
                        </p>
                        <p className="mt-1 text-slate-500">
                          Planned route: {recommendation.route.join(" → ")}
                        </p>
                      </div>
                    ))
                  ) : (
                    <p className="text-xs text-slate-700">
                      No feasible same-date trip was found by the current route and capacity checks.
                    </p>
                  )}
                  <p className="text-[11px] text-slate-600">
                    Cost assumptions are illustrative: NPR {aiRecommendations.cost_assumptions.fuel_price_npr_per_liter}/L fuel,
                    {" "}{aiRecommendations.cost_assumptions.fuel_efficiency_km_per_liter} km/L,
                    {" "}{aiRecommendations.cost_assumptions.maintenance_npr_per_km} NPR/km maintenance,
                    {" "}{aiRecommendations.cost_assumptions.driver_time_npr_per_hour} NPR/hour driver time.
                  </p>
                </div>
              )}
            </div>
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
              <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                <span className="text-xs font-semibold text-slate-700">
                  Route and red access legs are shown on the map above.
                </span>
              </div>
            </div>
          </details>
        </section>
      )}
    </div>
  );
}
