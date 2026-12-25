"use client";

import { useEffect, useRef, useState } from "react";
import L from "leaflet";

export interface TrackingPoint {
  key: string;
  type: string;
  label: string;
  lat: number;
  lng: number;
  request_id?: string | null;
}

interface TripProgressMapProps {
  points: TrackingPoint[];
  className?: string;
  showAccessLegsOnly?: boolean;
  demoMode?: boolean;
  onDemoLocationSelect?: (location: { lat: number; lng: number }) => void;
}

interface OsrmRouteResponse {
  code: string;
  message?: string;
  routes?: Array<{
    geometry?: {
      coordinates: [number, number][];
    };
  }>;
}

function markerIcon(type: string, showAccessLegsOnly: boolean) {
  const marker = type === "driver" ? "D" : type === "pickup" ? "P" : type === "dropoff" ? "O" : "H";
  const color =
    type === "driver" ? "#7c3aed" :
    type === "pickup" ? "#dc2626" :
    type === "dropoff" ? "#2563eb" :
    showAccessLegsOnly && (type === "start" || type === "end") ? "#f59e0b" :
    "#059669";
  return L.divIcon({
    className: "",
    html: `<div style="width:28px;height:28px;border:2px solid white;border-radius:50%;background:${color};color:white;display:flex;align-items:center;justify-content:center;font-weight:700;box-shadow:0 1px 5px #334155">${marker}</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

export default function TripProgressMap({
  points,
  className = "h-[70vh] min-h-[480px]",
  showAccessLegsOnly = false,
  demoMode = false,
  onDemoLocationSelect,
}: TripProgressMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layersRef = useRef<L.LayerGroup | null>(null);
  const hasInitialViewRef = useRef(false);
  const demoModeRef = useRef(demoMode);
  const onDemoLocationSelectRef = useRef(onDemoLocationSelect);
  const [routeError, setRouteError] = useState<string | null>(null);

  useEffect(() => {
    demoModeRef.current = demoMode;
    onDemoLocationSelectRef.current = onDemoLocationSelect;
  }, [demoMode, onDemoLocationSelect]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current).setView([27.7, 84.5], 6);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors · Routing via OSRM",
    }).addTo(map);
    map.on("click", (event) => {
      if (!demoModeRef.current) return;
      if (window.confirm("That point is outside the green route. Move the demo driver there anyway?")) {
        onDemoLocationSelectRef.current?.({
          lat: event.latlng.lat,
          lng: event.latlng.lng,
        });
      }
    });
    mapRef.current = map;
    layersRef.current = L.layerGroup().addTo(map);
    return () => {
      map.remove();
      mapRef.current = null;
      layersRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const layers = layersRef.current;
    if (!map || !layers) return;
    const activeMap = map;
    const activeLayers = layers;
    let cancelled = false;
    activeLayers.clearLayers();
    setRouteError(null);

    async function draw() {
      const bounds: [number, number][] = [];
      points.forEach((point) => {
        const marker = L.marker([point.lat, point.lng], {
          icon: markerIcon(point.type, showAccessLegsOnly),
          zIndexOffset: point.type === "driver" ? 1000 : 0,
        }).addTo(activeLayers);
        const tooltip = document.createElement("span");
        tooltip.textContent = point.label;
        marker.bindTooltip(tooltip);
        if (demoMode && !showAccessLegsOnly) {
          marker.on("click", (event) => {
            L.DomEvent.stopPropagation(event.originalEvent);
            onDemoLocationSelectRef.current?.({
              lat: point.lat,
              lng: point.lng,
            });
          });
        }
        bounds.push([point.lat, point.lng]);
      });

      async function drawDrivingRoute(routePoints: TrackingPoint[], color: string) {
        if (routePoints.length < 2) return;
        const coordinates = routePoints
          .map((point) => `${point.lng},${point.lat}`)
          .join(";");
        try {
          const response = await fetch(
            `https://router.project-osrm.org/route/v1/driving/${coordinates}?overview=full&geometries=geojson`,
          );
          if (!response.ok) {
            throw new Error(`Route directions failed (${response.status}).`);
          }
          const result: OsrmRouteResponse = await response.json();
          const geometry = result.routes?.[0]?.geometry?.coordinates;
          if (result.code !== "Ok" || !geometry?.length) {
            throw new Error(result.message || "No driving route is available for these stops.");
          }
          if (cancelled) return;
          const path = geometry.map(([lng, lat]) => [lat, lng] as [number, number]);
          const routeLine = L.polyline(path, {
            color,
            weight: demoMode && !showAccessLegsOnly ? 10 : 5,
            opacity: 0.9,
            bubblingMouseEvents: false,
          }).addTo(activeLayers);
          if (demoMode && !showAccessLegsOnly && color === "#059669") {
            routeLine.on("click", (event) => {
              L.DomEvent.stopPropagation(event.originalEvent);
              onDemoLocationSelectRef.current?.({
                lat: event.latlng.lat,
                lng: event.latlng.lng,
              });
            });
          }
          bounds.push(...path);
        } catch (error) {
          if (!cancelled) {
            setRouteError(
              error instanceof Error ? error.message : "Could not load road directions.",
            );
          }
        }
      }

      if (showAccessLegsOnly) {
        const pickup = points.find((point) => point.type === "pickup");
        const pickupHub = points.find((point) => point.type === "start");
        const dropoffHub = points.find((point) => point.type === "end");
        const dropoff = points.find((point) => point.type === "dropoff");
        if (pickup && pickupHub) {
          await drawDrivingRoute([pickup, pickupHub], "#dc2626");
        }
        if (dropoffHub && dropoff) {
          await drawDrivingRoute([dropoffHub, dropoff], "#dc2626");
        }
      } else {
        await drawDrivingRoute(points, "#059669");
      }

      if (!cancelled && bounds.length > 1 && !hasInitialViewRef.current) {
        activeMap.fitBounds(L.latLngBounds(bounds), { padding: [40, 40] });
        hasInitialViewRef.current = true;
      } else if (!cancelled && bounds.length === 1 && !hasInitialViewRef.current) {
        activeMap.setView(bounds[0], 10);
        hasInitialViewRef.current = true;
      }
    }

    void draw();
    return () => {
      cancelled = true;
    };
  }, [demoMode, points, showAccessLegsOnly]);

  return (
    <div className="space-y-2">
      <div
        ref={containerRef}
        className={`w-full overflow-hidden rounded-xl border border-slate-200 ${className}`}
        aria-label="Trip and shipment progress map"
      />
      {routeError && (
        <p role="status" className="text-sm text-amber-700">
          {routeError} Stops and the latest driver position are still shown.
        </p>
      )}
    </div>
  );
}
