"use client";

import { startTransition, useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { apiFetch } from "@/lib/api";
import { subscribeToDataChanges } from "@/lib/events";
import type { LiveUpdatesStatus } from "@/lib/events";
import type { TrackingPoint } from "@/components/TripProgressMap";

const TripProgressMap = dynamic(() => import("@/components/TripProgressMap"), {
  ssr: false,
  loading: () => (
    <div className="h-[70vh] min-h-[480px] w-full animate-pulse rounded-xl bg-slate-100" />
  ),
});

type DetailKind = "trip" | "shipment";
type TrackingStatus = "planned" | "active" | "completed" | "cancelled";
type ShipmentStatus = "pending" | "accepted" | "in_transit" | "delivered" | "cancelled";
type TripAction = "start" | "complete" | "cancel";
type RequestAction = "accept" | "pickup" | "deliver";
type LocationMode = "real" | "demo";

interface TrackingUser {
  role: "driver" | "shipper";
}

interface TrackingTrip {
  trip_id: string;
  start: string;
  end: string;
  route?: string[];
  departure_date: string;
  status: TrackingStatus;
  onboard_weight?: number;
  booked_weight?: number;
  max_weight?: number;
  remaining_capacity?: number;
}

interface TrackingRequest {
  request_id: string;
  category: string;
  item_description: string;
  weight: number;
  start: string;
  end: string;
  departure_date: string;
  status: ShipmentStatus;
  picked_up_at: string | null;
  delivered_at: string | null;
  trip_id: string | null;
  assigned_driver_id: string | null;
  offer_status?: "waiting" | null;
  shipper_name: string;
  shipper_id: string;
  can_accept?: boolean;
}

interface WaitingOffer {
  trip_id: string;
  driver_id: string;
  route: string[];
  departure_date: string;
  request_capacity: number;
  can_select: boolean;
  created_at: string;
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
  disclaimer: string;
  cost_assumptions: {
    fuel_price_npr_per_liter: number;
    fuel_efficiency_km_per_liter: number;
    maintenance_npr_per_km: number;
    driver_time_npr_per_hour: number;
  };
  recommendations: AIRecommendation[];
}

interface TrackingLocation {
  lat: number;
  lng: number;
  accuracy_meters: number | null;
  updated_at: string;
}

interface TrackingData {
  trip: TrackingTrip | null;
  request?: TrackingRequest;
  requests?: TrackingRequest[];
  waiting_offers?: WaitingOffer[];
  current_location: TrackingLocation | null;
  route_points: TrackingPoint[];
}

interface TrackingDetailProps {
  kind: DetailKind;
  id: string;
}

const SHIPMENT_STATUS_LABELS: Record<ShipmentStatus, string> = {
  pending: "Waiting for a driver",
  accepted: "Accepted · waiting for pickup",
  in_transit: "Picked up · on the way",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

const SHIPMENT_STATUS_COLORS: Record<ShipmentStatus, string> = {
  pending: "border-amber-200 bg-amber-50 text-amber-800",
  accepted: "border-blue-200 bg-blue-50 text-blue-800",
  in_transit: "border-violet-200 bg-violet-50 text-violet-800",
  delivered: "border-emerald-200 bg-emerald-50 text-emerald-800",
  cancelled: "border-red-200 bg-red-50 text-red-800",
};

function locationErrorMessage(error: GeolocationPositionError) {
  if (error.code === error.PERMISSION_DENIED) {
    return "Location permission was denied. Allow location access in your browser to share your trip position.";
  }
  if (error.code === error.POSITION_UNAVAILABLE) {
    return "Your device could not determine its current location.";
  }
  return "Getting your current location timed out. Location sharing will keep trying.";
}

export default function TrackingDetail({ kind, id }: TrackingDetailProps) {
  const [user, setUser] = useState<TrackingUser | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [data, setData] = useState<TrackingData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tripActionPending, setTripActionPending] = useState(false);
  const [processingRequestId, setProcessingRequestId] = useState<string | null>(null);
  const [cancellingShipment, setCancellingShipment] = useState(false);
  const [selectingDriver, setSelectingDriver] = useState(false);
  const [aiRecommendations, setAiRecommendations] = useState<{
    requestId: string;
    result: AIRecommendationResult;
  } | null>(null);
  const [loadingAiRequest, setLoadingAiRequest] = useState<{
    requestId: string;
    sequence: number;
  } | null>(null);
  const [aiRecommendationsError, setAiRecommendationsError] = useState<{
    requestId: string;
    message: string;
  } | null>(null);
  const aiRequestSequence = useRef(0);
  const [locationMode, setLocationMode] = useState<LocationMode>("demo");
  const [locationMessage, setLocationMessage] = useState<string | null>(null);
  const [liveUpdatesStatus, setLiveUpdatesStatus] = useState<LiveUpdatesStatus>("connecting");
  const [isVisible, setIsVisible] = useState(true);

  const refresh = useCallback(async () => {
    const endpoint = kind === "trip"
      ? `/api/trips/${encodeURIComponent(id)}/tracking`
      : `/api/requests/${encodeURIComponent(id)}/tracking`;
    const response = await apiFetch(endpoint);
    if (kind === "trip") {
      const requests = await apiFetch(`/api/trips/${encodeURIComponent(id)}/requests`);
      setData({ ...response, requests });
    } else {
      setData(response);
    }
    setError(null);
  }, [id, kind]);

  useEffect(() => {
    aiRequestSequence.current += 1;
  }, [id]);

  async function updateTripStatus(action: TripAction) {
    const confirmations: Record<TripAction, string> = {
      start: "Start this trip? You can mark each shipment picked up and delivered from this page.",
      complete: "Complete this trip? All assigned shipments must be delivered first.",
      cancel: "Cancel this planned trip? Accepted shipments will return to pending.",
    };
    if (!window.confirm(confirmations[action])) return;

    setTripActionPending(true);
    setError(null);
    try {
      await apiFetch(`/api/trips/${encodeURIComponent(id)}/${action}`, {
        method: "POST",
      });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `Could not ${action} trip.`);
    } finally {
      setTripActionPending(false);
    }
  }

  async function updateRequest(requestId: string, action: RequestAction) {
    setProcessingRequestId(requestId);
    setError(null);
    try {
      const endpoint = action === "accept"
        ? `/api/trips/${encodeURIComponent(id)}/requests/${encodeURIComponent(requestId)}/accept`
        : `/api/trips/${encodeURIComponent(id)}/requests/${encodeURIComponent(requestId)}/${action}`;
      await apiFetch(endpoint, { method: "POST" });
      await refresh();
    } catch (cause) {
      const actionLabel = action === "accept" ? "send offer" : `mark shipment ${action}`;
      setError(cause instanceof Error ? cause.message : `Could not ${actionLabel}.`);
    } finally {
      setProcessingRequestId(null);
    }
  }

  async function cancelShipment(requestId: string) {
    if (!window.confirm(`Cancel shipment ${requestId}? This cannot be undone.`)) return;
    setCancellingShipment(true);
    setError(null);
    try {
      await apiFetch(`/api/requests/${encodeURIComponent(requestId)}/cancel`, {
        method: "POST",
      });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not cancel shipment.");
    } finally {
      setCancellingShipment(false);
    }
  }

  async function selectDriver(tripId: string) {
    setSelectingDriver(true);
    setError(null);
    try {
      await apiFetch(`/api/requests/${encodeURIComponent(id)}/select-driver`, {
        method: "POST",
        body: JSON.stringify({ trip_id: tripId }),
      });
      await refresh();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not select this driver.",
      );
    } finally {
      setSelectingDriver(false);
    }
  }

  async function getAiRecommendations() {
    if (kind !== "shipment" || data?.request?.status !== "pending") return;
    const requestSequence = ++aiRequestSequence.current;
    setLoadingAiRequest({ requestId: id, sequence: requestSequence });
    setAiRecommendations(null);
    setAiRecommendationsError(null);
    try {
      const result = await apiFetch(
        `/api/requests/${encodeURIComponent(id)}/ai-recommendations`,
        { method: "POST" },
      );
      if (requestSequence === aiRequestSequence.current) {
        setAiRecommendations({ requestId: id, result });
      }
    } catch (cause) {
      if (requestSequence === aiRequestSequence.current) {
        setAiRecommendationsError({
          requestId: id,
          message: cause instanceof Error
            ? cause.message
            : "Could not generate AI offer estimates.",
        });
      }
    } finally {
      setLoadingAiRequest((current) =>
        current?.sequence === requestSequence ? null : current,
      );
    }
  }

  async function updateDemoLocation(location: { lat: number; lng: number }) {
    if (locationMode !== "demo") return;
    setLocationMessage("Updating demo location...");
    try {
      await apiFetch(`/api/trips/${encodeURIComponent(id)}/location`, {
        method: "POST",
        body: JSON.stringify({
          latitude: location.lat,
          longitude: location.lng,
        }),
      });
      setLocationMessage(
        `Demo location set to ${location.lat.toFixed(5)}, ${location.lng.toFixed(5)}.`,
      );
      await refresh();
    } catch (cause) {
      setLocationMessage(
        cause instanceof Error ? cause.message : "Could not update the demo location.",
      );
    }
  }

  useEffect(() => {
    try {
      const storedUser = localStorage.getItem("farkada_user");
      const token = localStorage.getItem("farkada_token");
      let parsedUser: TrackingUser | null = null;
      if (storedUser && token) {
        const savedUser = JSON.parse(storedUser) as TrackingUser;
        if (savedUser.role === "driver" || savedUser.role === "shipper") {
          parsedUser = savedUser;
        }
      }
      startTransition(() => {
        setUser(parsedUser);
        setAuthChecking(false);
      });
    } catch {
      startTransition(() => {
        setError("Your saved sign-in is invalid. Sign in again to view tracking.");
        setAuthChecking(false);
      });
    }
  }, []);

  useEffect(() => {
    if (!user || (kind === "trip" && user.role !== "driver") ||
      (kind === "shipment" && user.role !== "shipper")) {
      return;
    }
    void Promise.resolve()
      .then(refresh)
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : "Could not load tracking details.");
      })
  }, [kind, refresh, user]);

  useEffect(() => {
    if (!user) return;
    return subscribeToDataChanges(
      refresh,
      (status, message) => {
        setLiveUpdatesStatus(status);
        if (message) setError(message);
      },
    );
  }, [refresh, user]);

  useEffect(() => {
    function updateVisibility() {
      setIsVisible(document.visibilityState === "visible");
    }
    updateVisibility();
    document.addEventListener("visibilitychange", updateVisibility);
    return () => document.removeEventListener("visibilitychange", updateVisibility);
  }, []);

  useEffect(() => {
    if (
      kind !== "trip" ||
      user?.role !== "driver" ||
      data?.trip?.status !== "active" ||
      locationMode !== "real" ||
      !isVisible
    ) {
      return;
    }
    if (!navigator.geolocation) {
      return;
    }

    let stopped = false;
    let sending = false;
    let lastSentAt = 0;
    const watchId = navigator.geolocation.watchPosition(
      (position) => {
        if (stopped || sending || Date.now() - lastSentAt < 15_000) return;
        const { latitude, longitude, accuracy } = position.coords;
        if (
          latitude < 26.3 ||
          latitude > 30.5 ||
          longitude < 80 ||
          longitude > 88.3
        ) {
          setLocationMessage("Your current location is outside the supported Nepal map area.");
          return;
        }
        sending = true;
        lastSentAt = Date.now();
        void apiFetch(`/api/trips/${encodeURIComponent(id)}/location`, {
          method: "POST",
          body: JSON.stringify({
            latitude,
            longitude,
            accuracy_meters: accuracy,
          }),
        })
          .then(() => setLocationMessage("Sharing your live location with assigned shippers."))
          .catch((cause: unknown) => {
            setLocationMessage(
              cause instanceof Error ? cause.message : "Could not share your current location.",
            );
          })
          .finally(() => {
            sending = false;
          });
      },
      (cause) => setLocationMessage(locationErrorMessage(cause)),
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: 15_000 },
    );

    return () => {
      stopped = true;
      navigator.geolocation.clearWatch(watchId);
    };
  }, [data?.trip?.status, id, isVisible, kind, locationMode, user?.role]);

  if (authChecking) {
    return <main data-theme={kind === "trip" ? "driver" : "shipper"} className="min-h-screen bg-slate-50" aria-label="Checking sign-in" />;
  }

  if (!user) {
    return (
      <main data-theme={kind === "trip" ? "driver" : "shipper"} className="min-h-screen bg-slate-50 px-4 py-10">
        <section className="mx-auto max-w-xl rounded-2xl border bg-white p-6 text-center shadow-sm">
          <h1 className="text-xl font-bold text-slate-900">Sign in to view tracking</h1>
          <p className="mt-2 text-sm text-slate-600">Live trip and shipment details are only available to their owners.</p>
          <Link href="/sign-in" className="mt-5 inline-flex rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white">
            Go to sign in
          </Link>
        </section>
      </main>
    );
  }

  if ((kind === "trip" && user.role !== "driver") ||
    (kind === "shipment" && user.role !== "shipper")) {
    return (
      <main data-theme={kind === "trip" ? "driver" : "shipper"} className="min-h-screen bg-slate-50 px-4 py-10">
        <section className="mx-auto max-w-xl rounded-2xl border bg-white p-6 text-center shadow-sm">
          <h1 className="text-xl font-bold text-slate-900">This page is not available for your account</h1>
          <Link href="/sign-in" className="mt-5 inline-flex rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white">
            Return to dashboard
          </Link>
        </section>
      </main>
    );
  }

  const request = data?.request;
  const currentAiRecommendations =
    aiRecommendations?.requestId === id ? aiRecommendations.result : null;
  const currentAiRecommendationsError =
    aiRecommendationsError?.requestId === id
      ? aiRecommendationsError.message
      : null;
  const loadingAiRecommendations =
    loadingAiRequest?.requestId === id;
  const trip = kind === "trip" ? data?.trip : null;
  const tripRequests = kind === "trip" ? data?.requests || [] : [];
  const assignedRequests = tripRequests.filter(
    (tripRequest) => tripRequest.trip_id === trip?.trip_id,
  );
  const openShipments = assignedRequests.filter(
    (tripRequest) => tripRequest.status !== "delivered",
  ).length;
  const availableRequests = tripRequests.filter(
    (tripRequest) =>
      tripRequest.status === "pending" && tripRequest.offer_status !== "waiting",
  ).length;
  const waitingDriverOffers = tripRequests.filter(
    (tripRequest) =>
      tripRequest.status === "pending" && tripRequest.offer_status === "waiting",
  ).length;
  const showShipmentAccessLegsOnly =
    kind === "shipment" && request?.status === "pending";
  const offeredTripIds = new Set(
    data?.waiting_offers?.map((offer) => offer.trip_id) ?? [],
  );
  const aiOfferRecommendations =
    currentAiRecommendations?.recommendations.filter((recommendation) =>
      offeredTripIds.has(recommendation.trip_id),
    ) ?? [];
  const truckFullness =
    trip?.onboard_weight !== undefined && trip.max_weight !== undefined && trip.max_weight > 0
      ? Math.min(100, Math.max(0, Math.round((trip.onboard_weight / trip.max_weight) * 100)))
      : null;
  const truckFillColor =
    truckFullness !== null && truckFullness >= 90
      ? "bg-rose-600"
      : truckFullness !== null && truckFullness >= 75
        ? "bg-amber-500"
        : "bg-emerald-500";

  return (
    <main data-theme={kind === "trip" ? "driver" : "shipper"} className="min-h-screen bg-slate-50 px-3 py-5 text-slate-900 sm:px-6 sm:py-8">
      <div className="mx-auto max-w-7xl space-y-4">
        <Link href="/sign-in" className="inline-flex text-sm font-semibold text-emerald-800 hover:text-emerald-950">
          ← Back to dashboard
        </Link>

        <header className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
          {kind === "trip" && data?.trip ? (
            <>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Trip {data.trip.trip_id}</p>
              <h1 className="mt-1 text-2xl font-bold sm:text-3xl">{data.trip.start} → {data.trip.end}</h1>
              <p className="mt-2 text-sm text-slate-600">{data.trip.departure_date} · Trip status: <span className="font-semibold capitalize">{data.trip.status}</span></p>
            </>
          ) : request ? (
            <>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Shipment {request.request_id}</p>
              <h1 className="mt-1 text-2xl font-bold sm:text-3xl">{request.category}: {request.item_description}</h1>
              <p className="mt-2 text-sm text-slate-600">
                {request.start} → {request.end} · {request.weight} kg · {request.departure_date}
              </p>
            </>
          ) : (
            <h1 className="text-2xl font-bold">Tracking details</h1>
          )}
        </header>

        {!data && !error && <p className="rounded-xl bg-white p-4 text-sm text-slate-600">Loading map and tracking details...</p>}
        {error && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">{error}</p>}

        {data && (
          <>
            {kind === "trip" && trip?.status === "active" && (
              <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
                <div>
                  <p className="text-sm font-semibold text-slate-900">Driver location mode</p>
                  {locationMode === "demo" && (
                    <p className="mt-1 text-xs text-violet-800">
                      Click the green route to set the demo location. Clicking elsewhere asks before deviating.
                    </p>
                  )}
                </div>
                <div className="inline-flex rounded-lg border border-slate-200 p-1" role="group" aria-label="Driver location mode">
                  {(["real", "demo"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={locationMode === mode}
                      onClick={() => {
                        setLocationMode(mode);
                        setLocationMessage(
                          mode === "demo"
                            ? "Demo mode is on. Click a point on the green route to move the driver."
                            : "Real location mode is on. Waiting for browser GPS.",
                        );
                      }}
                      className={`rounded-md px-3 py-1.5 text-sm font-semibold capitalize ${
                        locationMode === mode
                          ? "bg-slate-900 text-white"
                          : "text-slate-600 hover:bg-slate-100"
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </section>
            )}

            <TripProgressMap
              points={data.route_points || []}
              showAccessLegsOnly={showShipmentAccessLegsOnly}
              demoMode={kind === "trip" && trip?.status === "active" && locationMode === "demo"}
              onDemoLocationSelect={updateDemoLocation}
            />

            {kind === "shipment" && request && (
              <section
                className={`rounded-xl border px-4 py-3 ${SHIPMENT_STATUS_COLORS[request.status]}`}
                aria-live="polite"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide">Shipment status</p>
                    <p className="mt-1 text-lg font-bold">
                      {request.status === "pending" && data.waiting_offers?.length
                        ? "Driver offers received · waiting for your selection"
                        : SHIPMENT_STATUS_LABELS[request.status]}
                    </p>
                    {request.status === "pending" && data.waiting_offers?.length ? (
                      <p className="mt-1 text-sm">
                        Offers received from{" "}
                        {data.waiting_offers.map((offer) => offer.driver_id).join(", ")}.
                        Select one to assign the shipment.
                      </p>
                    ) : null}
                    {(request.status === "accepted" ||
                      request.status === "in_transit" ||
                      request.status === "delivered") &&
                      request.assigned_driver_id && (
                        <p className="mt-1 text-sm">
                          Assigned driver {request.assigned_driver_id}.
                        </p>
                      )}
                    {request.status === "in_transit" && data.current_location && (
                      <p className="mt-1 text-sm">
                        Driver location last updated {new Date(data.current_location.updated_at).toLocaleString()}.
                      </p>
                    )}
                    {request.status === "delivered" && request.delivered_at && (
                      <p className="mt-1 text-sm">Delivered {new Date(request.delivered_at).toLocaleString()}.</p>
                    )}
                  </div>
                  {(request.status === "pending" || request.status === "accepted") && (
                    <button
                      type="button"
                      onClick={() => cancelShipment(request.request_id)}
                      disabled={cancellingShipment}
                      className="rounded-lg border border-current px-3 py-2 text-sm font-semibold hover:bg-white/60 disabled:opacity-60"
                    >
                      {cancellingShipment ? "Cancelling..." : "Cancel shipment"}
                    </button>
                  )}
                </div>
              </section>
            )}

            {kind === "shipment" && request?.status === "pending" && (
              <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    Driver offers
                  </h2>
                  <p className="mt-1 text-xs text-slate-600">
                    Drivers who offered are listed here. Choose one to assign the shipment.
                  </p>
                </div>
                {data.waiting_offers?.length ? (
                  <div className="space-y-2">
                    {data.waiting_offers.map((offer) => (
                      <div
                        key={offer.trip_id}
                        className="rounded-lg border border-slate-200 bg-slate-50 p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-slate-900">
                            {offer.driver_id} · {offer.departure_date}
                          </span>
                          <span className={`text-xs font-semibold ${
                            offer.can_select ? "text-emerald-700" : "text-amber-700"
                          }`}>
                            {offer.can_select ? "Waiting for selection" : "No longer eligible"}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-600">
                          {offer.request_capacity} kg available · {offer.route.join(" → ")}
                        </p>
                        {offer.can_select && (
                          <button
                            type="button"
                            onClick={() => void selectDriver(offer.trip_id)}
                            disabled={selectingDriver}
                            className="mt-2 rounded-lg border border-emerald-700 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-60"
                          >
                            {selectingDriver ? "Assigning..." : "Select this driver"}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-slate-600">
                    No drivers have offered yet. The shipment remains visible to eligible drivers.
                  </p>
                )}
              </section>
            )}

            {kind === "shipment" && request?.status === "pending" && (
              <section className="space-y-3 rounded-xl border border-violet-200 bg-violet-50 p-4">
                <div>
                  <h2 className="text-sm font-bold text-violet-950">
                    Experimental AI offer estimates
                  </h2>
                  <p className="mt-1 text-xs text-violet-900">
                    Synthetic estimates are advisory, specific to this shipment, and do not assign a driver.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void getAiRecommendations()}
                  disabled={loadingAiRecommendations || !data.waiting_offers?.length}
                  className="rounded-lg bg-violet-800 px-3 py-2 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-60"
                >
                  {loadingAiRecommendations
                    ? "Generating estimates..."
                    : currentAiRecommendations
                      ? "Refresh offer estimates"
                      : "Estimate driver offers"}
                </button>
                {!data.waiting_offers?.length && (
                  <p className="text-xs text-violet-900">
                    Estimates become available after drivers submit offers.
                  </p>
                )}
                {currentAiRecommendationsError && (
                  <p className="text-xs text-rose-800" role="alert">
                    {currentAiRecommendationsError}
                  </p>
                )}
                {currentAiRecommendations && (
                  <div className="space-y-2">
                    <p className="text-xs text-violet-900">
                      {currentAiRecommendations.disclaimer}
                    </p>
                    {aiOfferRecommendations.length > 0 ? (
                      aiOfferRecommendations.map((recommendation) => (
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
                        No current driver offers have a recommendation to show.
                      </p>
                    )}
                    <p className="text-[11px] text-slate-600">
                      Cost assumptions are illustrative: NPR{" "}
                      {currentAiRecommendations.cost_assumptions.fuel_price_npr_per_liter}/L fuel,
                      {" "}{currentAiRecommendations.cost_assumptions.fuel_efficiency_km_per_liter} km/L,
                      {" "}{currentAiRecommendations.cost_assumptions.maintenance_npr_per_km} NPR/km maintenance,
                      {" "}{currentAiRecommendations.cost_assumptions.driver_time_npr_per_hour} NPR/hour driver time.
                    </p>
                  </div>
                )}
              </section>
            )}

            {kind === "trip" && trip && (
              <>
                <section className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3">
                  <div>
                    <p className="text-sm font-bold capitalize text-slate-900">
                      Trip {trip.status}
                    </p>
                    <p className="text-xs text-slate-600" role="status">
                      {trip.status === "active"
                        ? locationMessage ||
                          (data.current_location
                            ? `Location updated ${new Date(data.current_location.updated_at).toLocaleTimeString()}.`
                            : typeof navigator !== "undefined" && !navigator.geolocation
                              ? "This browser does not support location sharing."
                              : "Waiting for location permission.")
                        : "Live location sharing is off."}
                    </p>
                  </div>
                  <div className="w-full text-xs font-semibold text-slate-600 sm:w-56">
                    {trip.onboard_weight !== undefined &&
                      trip.booked_weight !== undefined &&
                      trip.max_weight !== undefined &&
                      trip.remaining_capacity !== undefined && (
                        <>
                          <p className="text-right">
                            On truck: {trip.onboard_weight} / {trip.max_weight} kg
                          </p>
                          <div
                            className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200"
                            role="progressbar"
                            aria-label="Truck weight capacity used"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={truckFullness ?? 0}
                            aria-valuetext={`${trip.onboard_weight} of ${trip.max_weight} kg on truck`}
                          >
                            <div
                              className={`h-full rounded-full transition-[width] duration-300 ${truckFillColor}`}
                              style={{ width: `${truckFullness ?? 0}%` }}
                            />
                          </div>
                          <p className="mt-1 text-right">
                            Reserved peak: {trip.booked_weight} kg · {trip.remaining_capacity} kg available
                          </p>
                        </>
                      )}
                    <p className="mt-1 text-right">Live updates {liveUpdatesStatus}</p>
                  </div>
                </section>

                <details className="rounded-xl border border-slate-200 bg-white">
                  <summary className="cursor-pointer list-none px-4 py-3 text-sm font-semibold text-slate-800">
                    Trip controls and loads
                    <span className="ml-2 text-xs font-normal text-slate-500">
                      {assignedRequests.length} assigned · {availableRequests} available · {waitingDriverOffers} offers waiting on shipper
                    </span>
                  </summary>
                  <div className="space-y-4 border-t border-slate-200 p-4">
                    <div className="flex flex-wrap gap-2">
                      {trip.status === "planned" && (
                        <>
                          <button
                            type="button"
                            onClick={() => updateTripStatus("start")}
                            disabled={tripActionPending}
                            className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                          >
                            {tripActionPending ? "Updating..." : "Start trip"}
                          </button>
                          <button
                            type="button"
                            onClick={() => updateTripStatus("cancel")}
                            disabled={tripActionPending}
                            className="rounded-lg border border-red-200 px-3 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
                          >
                            Cancel trip
                          </button>
                        </>
                      )}
                      {trip.status === "active" && (
                        <button
                          type="button"
                          onClick={() => updateTripStatus("complete")}
                          disabled={tripActionPending || openShipments > 0}
                          className="rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                        >
                          {tripActionPending ? "Updating..." : "Complete trip"}
                        </button>
                      )}
                    </div>

                    {trip.status === "active" && openShipments > 0 && (
                      <p className="text-xs text-amber-700">
                        Deliver all assigned shipments before completing the trip.
                      </p>
                    )}

                    <div className="space-y-2">
                      {tripRequests.map((tripRequest) => (
                        <div
                          key={tripRequest.request_id}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-3"
                        >
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-900">
                              {tripRequest.category} · {tripRequest.item_description} · {tripRequest.weight} kg
                            </p>
                            <p className="text-xs text-slate-600">
                              {tripRequest.start} → {tripRequest.end} · {tripRequest.shipper_name}
                            </p>
                            <p className="text-xs text-slate-500">
                              {tripRequest.status === "pending" &&
                              tripRequest.offer_status === "waiting"
                                ? "Offer sent · waiting for shipper selection"
                                : tripRequest.status.replace("_", " ")}
                            </p>
                          </div>
                          {tripRequest.status === "pending" ? (
                            tripRequest.offer_status === "waiting" ? (
                              <span className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
                                Waiting
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => updateRequest(tripRequest.request_id, "accept")}
                                disabled={!tripRequest.can_accept || processingRequestId !== null}
                                className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                              >
                                {processingRequestId === tripRequest.request_id
                                  ? "Sending offer..."
                                  : tripRequest.can_accept
                                    ? "Offer to carry"
                                    : "Not enough capacity"}
                              </button>
                            )
                          ) : trip.status === "active" &&
                            tripRequest.trip_id === trip.trip_id &&
                            tripRequest.status === "accepted" ? (
                            <button
                              type="button"
                              onClick={() => updateRequest(tripRequest.request_id, "pickup")}
                              disabled={processingRequestId !== null}
                              className="rounded-lg bg-blue-700 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                            >
                              {processingRequestId === tripRequest.request_id ? "Updating..." : "Mark picked up"}
                            </button>
                          ) : trip.status === "active" &&
                            tripRequest.trip_id === trip.trip_id &&
                            tripRequest.status === "in_transit" ? (
                            <button
                              type="button"
                              onClick={() => updateRequest(tripRequest.request_id, "deliver")}
                              disabled={processingRequestId !== null}
                              className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                            >
                              {processingRequestId === tripRequest.request_id ? "Updating..." : "Mark delivered"}
                            </button>
                          ) : null}
                        </div>
                      ))}
                      {tripRequests.length === 0 && (
                        <p className="text-sm text-slate-500">
                          No matching shipment requests or assigned loads yet.
                        </p>
                      )}
                    </div>
                  </div>
                </details>
              </>
            )}
          </>
        )}

        {kind === "shipment" && (
          <p className="text-xs text-slate-500" role="status">Live updates: {liveUpdatesStatus}</p>
        )}
      </div>
    </main>
  );
}
