"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { apiFetch } from "@/lib/api";
import { subscribeToDataChanges } from "@/lib/events";
import type { LiveUpdatesStatus } from "@/lib/events";
import { useLanguage } from "@/components/LanguageProvider";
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

interface DriverOffer {
  trip_id: string;
  driver_id: string;
  route: string[];
  departure_date: string;
  request_capacity: number;
  can_select: boolean;
  created_at: string;
}

interface TransportRequest {
  request_id: string;
  shipper_id: string;
  status: "pending" | "accepted" | "in_transit" | "delivered" | "cancelled";
  assigned_driver_id: string | null;
  waiting_offers: DriverOffer[];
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
  waiting_offers: DriverOffer[];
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
  "Food and beverages",
  "Construction materials",
  "Textiles and garments",
  "Electronics and appliances",
  "Furniture and household goods",
  "Automotive parts",
];

const SHIPMENT_CATEGORY_TRANSLATIONS: Record<string, string> = {
  "Chemical goods": "रासायनिक सामान",
  "Heavy metals": "भारी धातु",
  "Farming goods": "कृषि सामग्री",
  "Industrial items": "औद्योगिक सामान",
  "Food and beverages": "खाद्य तथा पेय पदार्थ",
  "Construction materials": "निर्माण सामग्री",
  "Textiles and garments": "कपडा तथा पोशाक",
  "Electronics and appliances": "इलेक्ट्रोनिक्स तथा उपकरण",
  "Furniture and household goods": "फर्निचर तथा घरायसी सामान",
  "Automotive parts": "सवारी साधनका पार्टपुर्जा",
};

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
  const { t } = useLanguage();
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
  const [selectingDriver, setSelectingDriver] = useState(false);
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

  async function selectDriver(tripId: string) {
    if (!result) return;
    setSelectingDriver(true);
    setError(null);
    try {
      const data = await apiFetch(
        `/api/requests/${encodeURIComponent(result.request.request_id)}/select-driver`,
        {
          method: "POST",
          body: JSON.stringify({ trip_id: tripId }),
        },
      );
      setResult({
        request: data.request,
        waiting_offers: data.waiting_offers,
        assigned_trip: data.trip || undefined,
      });
      await refreshRequests();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not select this driver.");
    } finally {
      setSelectingDriver(false);
    }
  }

  const routePreview =
    result?.assigned_trip?.route ||
    result?.waiting_offers[0]?.route ||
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
                waiting_offers: latestStatus.waiting_offers,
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
          <h2 className="text-xl font-bold text-slate-900">{t("Request Backhaul Transport", "फर्कने यात्रामा सामान पठाउनुहोस्")}</h2>
        </div>
        <p className="text-xs text-slate-500">{t("Shipper ID", "सामान पठाउने आईडी")}: {shipperId}</p>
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

      <section className="space-y-3" aria-label={t("Shipment route planner", "ढुवानी मार्ग योजना")}>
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
          <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-red-600" />{t("Pickup/drop-off routes", "उठाउने/झार्ने मार्ग")}</span>
          <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-orange-500" />{t("Off-road pins", "सडकबाहिरका स्थान")}</span>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {(["pickup", "dropoff"] as const).map((endpoint) => {
            const isPickup = endpoint === "pickup";
            const location = isPickup ? pickupLocation : dropoffLocation;
            const title = isPickup ? t("Pickup location", "सामान उठाउने स्थान") : t("Drop-off location", "सामान झार्ने स्थान");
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
                    placeholder={t(`Search ${title.toLowerCase()}`, `${isPickup ? "उठाउने स्थान" : "झार्ने स्थान"} खोज्नुहोस्`)}
                    className="min-w-0 flex-1 rounded-lg border p-2 text-sm text-slate-900"
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    onClick={() => void searchLocation(endpoint)}
                    disabled={searching[endpoint]}
                    className="rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                  >
                    {searching[endpoint] ? t("Searching...", "खोज्दैछ...") : t("Search", "खोज्नुहोस्")}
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
                    ? t("Click the map to place this point", "यो स्थान राख्न नक्सामा क्लिक गर्नुहोस्")
                    : t("Choose this point on the map", "यो स्थान नक्सामा छान्नुहोस्")}
                </button>
                <button
                  type="button"
                  onClick={() => void locateCurrentDevice(endpoint)}
                  disabled={locating[endpoint]}
                  className="ml-3 text-xs font-semibold text-slate-700 underline disabled:opacity-60"
                >
                  {locating[endpoint] ? t("Getting location...", "स्थान पत्ता लगाउँदैछ...") : t("Use my location", "मेरो स्थान प्रयोग गर्नुहोस्")}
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
                    {t("Selected", "छानिएको")}: {location.label}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-xs text-slate-600">
                    {isPickup ? t("Pickup corridor", "उठाउने मार्ग केन्द्र") : t("Drop-off corridor", "झार्ने मार्ग केन्द्र")}:{" "}
                    <strong>
                      {selectedCorridor
                        ? `${selectedCorridor} (manual)`
                        : roadCorridor
                          ? `${roadCorridor.node} (${roadCorridor.distanceKm.toFixed(1)} km by road)`
                          : !location
                            ? t("select a location", "स्थान छान्नुहोस्")
                          : roadCorridorError
                            ? t("road lookup failed", "सडक खोज्न सकिएन")
                            : t("finding nearest road hub...", "नजिकको सडक केन्द्र खोजिँदैछ...")}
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
                    {t("Choose on map", "नक्सामा छान्नुहोस्")}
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
                      {t("Use nearest", "नजिकको प्रयोग गर्नुहोस्")}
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
          {t("Simulated roadblock", "नमुना सडक अवरोध")}: <strong>{blockedEdge[0]} ↔ {blockedEdge[1]}</strong>
        </div>
      )}

      <details className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
        <summary className="cursor-pointer text-xs font-semibold text-slate-600">
          {t("Demo controls", "डेमो नियन्त्रण")}
        </summary>
        <p className="mt-2 text-xs text-slate-500">
          {t("Simulate a blocked road for demonstration only. This does not report live traffic.", "डेमोका लागि मात्र सडक अवरोध देखाउनुहोस्। यसले वास्तविक ट्राफिकको जानकारी दिँदैन।")}
        </p>
        <button
          type="button"
          onClick={toggleRoadblock}
          className={`mt-2 rounded-lg px-3 py-1.5 text-xs font-semibold text-white transition ${
            blockedEdge ? "bg-emerald-600 hover:bg-emerald-700" : "bg-red-600 hover:bg-red-700"
          }`}
        >
          {blockedEdge ? t("Clear simulated roadblock", "नमुना सडक अवरोध हटाउनुहोस्") : t("Simulate roadblock", "नमुना सडक अवरोध देखाउनुहोस्")}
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
            <label className="block text-sm font-medium text-slate-700 mb-1">{t("Load weight (kg)", "सामानको तौल (केजी)")}</label>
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
            <label className="block text-sm font-medium text-slate-700 mb-1">{t("Package category", "सामानको प्रकार")}</label>
            <select
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              className="w-full p-2 border rounded-lg text-slate-900"
            >
              {SHIPMENT_CATEGORIES.map((shipmentCategory) => (
                <option key={shipmentCategory} value={shipmentCategory}>
                  {t(shipmentCategory, SHIPMENT_CATEGORY_TRANSLATIONS[shipmentCategory])}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">{t("Item description", "सामानको विवरण")}</label>
          <input
            type="text"
            value={itemDescription}
            onChange={(event) => setItemDescription(event.target.value)}
            maxLength={120}
            placeholder={t("Describe the item being shipped", "पठाइने सामानको विवरण लेख्नुहोस्")}
            className="w-full p-2 border rounded-lg text-slate-900"
            required
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">{t("Planned travel date", "योजनाबद्ध यात्रा मिति")}</label>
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
          {loading ? t("Posting request...", "अनुरोध पठाउँदैछ...") : t("Post Transport Request", "ढुवानी अनुरोध पठाउनुहोस्")}
        </button>
      </form>

      <section className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-sm font-bold uppercase tracking-wide text-slate-700">
            {t("Your shipment requests", "तपाईंका ढुवानी अनुरोधहरू")} ({requests.length})
          </h3>
          {loadingRequests && <p className="shrink-0 text-xs text-slate-500">{t("Loading...", "लोड हुँदैछ...")}</p>}
        </div>
        <div className="grid grid-cols-3 gap-2" role="tablist" aria-label={t("Shipment history", "ढुवानी इतिहास")}>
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
              {tab === "current" ? t("Current", "हालका") : tab === "past" ? t("Past", "विगतका") : t("Cancelled", "रद्द गरिएका")} <span className="opacity-75">({requestsByTab[tab].length})</span>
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
                    ? t(`Assigned to ${request.assigned_driver_id || "driver"} · awaiting pickup`, `${request.assigned_driver_id || "चालक"} लाई तोकियो · उठाउन बाँकी`)
                    : request.status === "in_transit"
                      ? t("Picked up · in transit", "उठाइयो · बाटोमा")
                        : request.status === "pending" && request.waiting_offers.length > 0
                          ? t(`Driver offers received (${request.waiting_offers.length})`, `चालकका प्रस्तावहरू प्राप्त भए (${request.waiting_offers.length})`)
                        : request.status === "pending" ? t("Pending", "प्रतीक्षामा") : request.status === "delivered" ? t("Delivered", "पुगाइयो") : t("Cancelled", "रद्द")}
                </p>
                {request.status === "pending" && request.waiting_offers.length > 0 && (
                  <p className="text-xs text-slate-600">
                    {t("Offers from", "प्रस्तावक चालकहरू")}: {request.waiting_offers.map((offer) => offer.driver_id).join(", ")}
                  </p>
                )}
                <span className="mt-1 block text-xs font-semibold text-emerald-800">
                  {t("View shipment map and details →", "ढुवानीको नक्सा र विवरण हेर्नुहोस् →")}
                </span>
            </Link>
          ))}
          {!loadingRequests && visibleRequests.length === 0 && (
            <p className="text-sm text-slate-500">
              {shipmentTab === "current"
                ? t("No current shipments.", "हाल कुनै ढुवानी छैन।")
                : shipmentTab === "past"
                  ? t("No delivered shipments yet.", "अहिलेसम्म कुनै ढुवानी पुगेको छैन।")
                  : t("No cancelled shipments.", "रद्द गरिएका ढुवानी छैनन्।")}
            </p>
          )}
        </div>
      </section>

      {result && (
        <section className="p-4 bg-slate-50 border rounded-xl space-y-3">
          <div className="text-sm text-slate-800">
            <p className={`font-semibold ${result.request.status === "pending" ? "text-amber-700" : "text-emerald-700"}`}>
              {t("Request", "अनुरोध")} {result.request.request_id}: {result.request.status === "pending" ? t("Pending", "प्रतीक्षामा") : result.request.status === "accepted" ? t("Accepted", "स्वीकृत") : result.request.status === "in_transit" ? t("In transit", "बाटोमा") : result.request.status === "delivered" ? t("Delivered", "पुगाइयो") : t("Cancelled", "रद्द")}
              {result.assigned_trip ? ` · ${t("Driver", "चालक")} ${result.assigned_trip.driver_id}` : ""}
            </p>
            <p className="mt-1">
              {result.request.start_location?.label || result.request.start} →{" "}
              {result.request.end_location?.label || result.request.end} ·{" "}
              {result.request.departure_date}
            </p>
            <p className="mt-1 text-xs text-slate-600">
              {t("Corridor", "मार्ग")}: {result.request.start} → {result.request.end}
            </p>
            {result.request.status === "pending" && (
              <p className="mt-1 text-xs text-slate-600">
                {result.waiting_offers.length > 0
                  ? t(`Offers received from ${result.waiting_offers.map((offer) => offer.driver_id).join(", ")}. Choose one to assign the shipment.`, `${result.waiting_offers.map((offer) => offer.driver_id).join(", ")} बाट प्रस्ताव प्राप्त भयो। ढुवानी तोक्न एउटा छान्नुहोस्।`)
                  : t("The request is available to eligible drivers. Waiting for offers.", "यो अनुरोध योग्य चालकहरूका लागि उपलब्ध छ। प्रस्तावको प्रतीक्षामा।")}
              </p>
            )}
          </div>
          {result.request.status === "pending" && result.waiting_offers.length === 0 && (
            <p className="text-xs text-slate-600">
              {t("No drivers have offered yet. The shipment remains visible to eligible drivers.", "अहिलेसम्म कुनै चालकले प्रस्ताव पठाएको छैन। यो ढुवानी योग्य चालकहरूलाई देखिइरहन्छ।")}
            </p>
          )}
          <details className="rounded-lg border border-slate-200 bg-white px-3 py-2">
            <summary className="cursor-pointer text-xs font-semibold text-slate-600">
              {result.request.status === "pending"
                ? t("Review driver offers / route details", "चालकका प्रस्ताव / मार्ग विवरण हेर्नुहोस्")
                : t("Route and matching details", "मार्ग र मिलान विवरण")}
            </summary>
            <div className="mt-3 space-y-3">
              {result.request.status === "pending" && result.waiting_offers.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-slate-600">
                    {t("Driver offers", "चालकका प्रस्तावहरू")} ({result.waiting_offers.length})
                  </h3>
                  {result.waiting_offers.map((offer) => (
                    <div
                      key={offer.trip_id}
                      className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">{offer.driver_id} · {offer.departure_date}</span>
                        <span className={offer.can_select ? "font-semibold text-emerald-700" : "font-semibold text-amber-700"}>
                          {offer.can_select ? t("Waiting for shipper selection", "सामान पठाउनेको छनोटको प्रतीक्षामा") : t("No longer eligible", "अब योग्य छैन")}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-600">{offer.route.join(" → ")}</p>
                      <p className="mt-1 text-xs text-slate-600">
                        {offer.request_capacity} kg {t("available on this load's route segment", "यो सामानको मार्गमा उपलब्ध")}
                      </p>
                      {offer.can_select && (
                        <button
                          type="button"
                          onClick={() => void selectDriver(offer.trip_id)}
                          disabled={selectingDriver}
                          className="mt-2 rounded-lg border border-emerald-700 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-60"
                        >
                          {selectingDriver ? t("Assigning...", "तोकिँदैछ...") : t("Select this driver", "यो चालक छान्नुहोस्")}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {result.assigned_trip && (
                <p className="text-xs text-slate-600">
                  {t("Assigned trip route", "तोकिएको यात्राको मार्ग")}: {result.assigned_trip.route.join(" → ")}
                </p>
              )}
              <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                <span className="text-xs font-semibold text-slate-700">
                  {t("Route and red access legs are shown on the map above.", "मार्ग र रातो पहुँच मार्गहरू माथिको नक्सामा देखाइएका छन्।")}
                </span>
              </div>
            </div>
          </details>
        </section>
      )}
    </div>
  );
}
