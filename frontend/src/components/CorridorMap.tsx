"use client";

import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import {
  type CorridorCoordinates,
  type LocationEndpoint,
  type MapLocation,
  type MapSelectionMode,
} from "@/lib/locations";

interface OsrmWaypoint {
  distance: number;
  location: [number, number];
}

interface OsrmRouteResponse {
  code: string;
  message?: string;
  routes?: Array<{
    geometry?: {
      coordinates: [number, number][];
    };
  }>;
  waypoints?: OsrmWaypoint[];
}

interface DrivingGeometry {
  coordinates: [number, number][];
  waypoints: OsrmWaypoint[];
}

interface CorridorMapProps {
  coordinates: CorridorCoordinates;
  route: string[];
  blockedEdge: string[] | null;
  pickupLocation: MapLocation | null;
  dropoffLocation: MapLocation | null;
  pickupCorridor: string | null;
  dropoffCorridor: string | null;
  pickupRoadCorridor: string | null;
  dropoffRoadCorridor: string | null;
  showCorridorRoute?: boolean;
  selectionMode: MapSelectionMode;
  onMapLocationSelect?: (endpoint: LocationEndpoint, location: MapLocation) => void;
  onCorridorSelect?: (node: string) => void;
  hubSelectionMode?: "start" | "end";
  selectedStart?: string;
  selectedEnd?: string;
  onHubSelect?: (node: string) => void;
}

async function fetchDrivingGeometry(
  points: [number, number][],
): Promise<DrivingGeometry> {
  if (points.length < 2) return { coordinates: points, waypoints: [] };
  const coordinates = points.map(([lat, lng]) => `${lng},${lat}`).join(";");
  const response = await fetch(
    `https://router.project-osrm.org/route/v1/driving/${coordinates}?overview=full&geometries=geojson`,
  );
  if (!response.ok) {
    throw new Error(`Route directions failed (${response.status}).`);
  }

  const result: OsrmRouteResponse = await response.json();
  const routeCoordinates = result.routes?.[0]?.geometry?.coordinates;
  if (result.code !== "Ok" || !routeCoordinates?.length) {
    throw new Error(result.message || "No driving route is available for this leg.");
  }
  return {
    coordinates: routeCoordinates.map(([lng, lat]) => [lat, lng]),
    waypoints: result.waypoints || [],
  };
}

function createPopupContent(title: string, description: string) {
  const container = document.createElement("div");
  const heading = document.createElement("strong");
  heading.textContent = title;
  const detail = document.createElement("div");
  detail.textContent = description;
  container.append(heading, detail);
  return container;
}

function createPinIcon(label: string, color: string) {
  return L.divIcon({
    className: "",
    html: `<div style="width:28px;height:28px;border:2px solid white;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:${color};color:white;display:flex;align-items:center;justify-content:center;font-weight:700;box-shadow:0 1px 5px #334155"><span style="transform:rotate(45deg)">${label}</span></div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 28],
  });
}

export default function CorridorMap({
  coordinates,
  route,
  blockedEdge,
  pickupLocation,
  dropoffLocation,
  pickupCorridor,
  dropoffCorridor,
  pickupRoadCorridor,
  dropoffRoadCorridor,
  showCorridorRoute = true,
  selectionMode,
  onMapLocationSelect,
  onCorridorSelect,
  hubSelectionMode,
  selectedStart,
  selectedEnd,
  onHubSelect,
}: CorridorMapProps) {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const selectionModeRef = useRef(selectionMode);
  const onMapLocationSelectRef = useRef(onMapLocationSelect);
  const onCorridorSelectRef = useRef(onCorridorSelect);
  const onHubSelectRef = useRef(onHubSelect);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [routeWarnings, setRouteWarnings] = useState<string[]>([]);

  useEffect(() => {
    selectionModeRef.current = selectionMode;
    onMapLocationSelectRef.current = onMapLocationSelect;
    onCorridorSelectRef.current = onCorridorSelect;
    onHubSelectRef.current = onHubSelect;
  }, [selectionMode, onMapLocationSelect, onCorridorSelect, onHubSelect]);

  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const nepalBounds = L.latLngBounds([26.3, 80.0], [30.5, 88.3]);
    const map = L.map(mapContainerRef.current, {
      maxBounds: nepalBounds,
      maxBoundsViscosity: 1,
    }).setView([27.7, 84.5], 6);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors · Routing via OSRM",
    }).addTo(map);
    map.on("click", (event) => {
      const mode = selectionModeRef.current;
      if (mode !== "pickup" && mode !== "dropoff") return;
      onMapLocationSelectRef.current?.(mode, {
        lat: event.latlng.lat,
        lng: event.latlng.lng,
        label: `Pinned location (${event.latlng.lat.toFixed(5)}, ${event.latlng.lng.toFixed(5)})`,
      });
    });
    mapRef.current = map;
    layerGroupRef.current = L.layerGroup().addTo(map);
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const layerGroup = layerGroupRef.current;
    const leafletMap = mapRef.current;
    if (!layerGroup || !leafletMap) return;

    let cancelled = false;
    layerGroup.clearLayers();
    setRouteError(null);
    setRouteWarnings([]);

    async function draw(activeLayerGroup: L.LayerGroup, activeMap: L.Map) {
      const allBounds: [number, number][] = [];
      const snapWarnings = new Set<string>();
      const drawSnapConnector = (
        point: [number, number],
        waypoint: OsrmWaypoint | undefined,
        label: string,
      ) => {
        if (!waypoint || waypoint.distance < 100) return;
        const snappedPoint: [number, number] = [
          waypoint.location[1],
          waypoint.location[0],
        ];
        L.polyline([point, snappedPoint], {
          color: "#f97316",
          weight: 2,
          dashArray: "4, 6",
          opacity: 0.9,
        })
          .bindTooltip(`${label} road snap: ${Math.round(waypoint.distance)} m`)
          .addTo(activeLayerGroup);
        allBounds.push(point, snappedPoint);
        if (waypoint.distance > 500) {
          snapWarnings.add(
            `${label} is ${Math.round(waypoint.distance)} m from the nearest routable road.`,
          );
        }
      };
      const pickupNode =
        pickupCorridor ||
        pickupRoadCorridor;
      const dropoffNode =
        dropoffCorridor ||
        dropoffRoadCorridor;
      const pickupHub = pickupNode ? coordinates[pickupNode] : null;
      const dropoffHub = dropoffNode ? coordinates[dropoffNode] : null;

      if (showCorridorRoute && blockedEdge?.length === 2) {
        const start = coordinates[blockedEdge[0]];
        const end = coordinates[blockedEdge[1]];
        if (start && end) {
          const routeGeometry = await fetchDrivingGeometry([start, end]);
          if (cancelled) return;
          L.polyline(routeGeometry.coordinates, {
            color: "#991b1b",
            weight: 6,
            dashArray: "10, 8",
          }).bindTooltip(`BLOCKED: ${blockedEdge[0]} ↔ ${blockedEdge[1]}`).addTo(activeLayerGroup);
          allBounds.push(...routeGeometry.coordinates);
        }
      }

      if (pickupLocation && pickupHub && pickupNode) {
        const routeGeometry = await fetchDrivingGeometry([
          [pickupLocation.lat, pickupLocation.lng],
          pickupHub,
        ]);
        if (cancelled) return;
        L.polyline(routeGeometry.coordinates, {
          color: "#dc2626",
          weight: 5,
          opacity: 0.95,
        }).bindTooltip(`Pickup access route to ${pickupNode}`).addTo(activeLayerGroup);
        allBounds.push(...routeGeometry.coordinates);
        drawSnapConnector(
          [pickupLocation.lat, pickupLocation.lng],
          routeGeometry.waypoints[0],
          "Pickup pin",
        );
        drawSnapConnector(pickupHub, routeGeometry.waypoints[1], `${pickupNode} hub`);
      }

      if (showCorridorRoute && route.length > 1) {
        const routePoints = route
          .map((node) => coordinates[node])
          .filter((point): point is [number, number] => Boolean(point));
        if (routePoints.length > 1) {
          const routeGeometry = await fetchDrivingGeometry(routePoints);
          if (cancelled) return;
          L.polyline(routeGeometry.coordinates, {
            color: "#059669",
            weight: 5,
            opacity: 0.95,
          }).bindTooltip("Backhaul truck corridor route").addTo(activeLayerGroup);
          allBounds.push(...routeGeometry.coordinates);
        }
      }

      if (dropoffLocation && dropoffHub && dropoffNode) {
        const routeGeometry = await fetchDrivingGeometry([
          dropoffHub,
          [dropoffLocation.lat, dropoffLocation.lng],
        ]);
        if (cancelled) return;
        L.polyline(routeGeometry.coordinates, {
          color: "#dc2626",
          weight: 5,
          opacity: 0.95,
        }).bindTooltip(`Drop-off access route from ${dropoffNode}`).addTo(activeLayerGroup);
        allBounds.push(...routeGeometry.coordinates);
        drawSnapConnector(dropoffHub, routeGeometry.waypoints[0], `${dropoffNode} hub`);
        drawSnapConnector(
          [dropoffLocation.lat, dropoffLocation.lng],
          routeGeometry.waypoints[1],
          "Drop-off pin",
        );
      }
      setRouteWarnings(Array.from(snapWarnings));

      for (const [endpoint, location, corridor, color] of [
        ["Pickup", pickupLocation, pickupNode, "#dc2626"],
        ["Drop-off", dropoffLocation, dropoffNode, "#2563eb"],
      ] as const) {
        if (!location) continue;
        const marker = L.marker([location.lat, location.lng], {
          icon: createPinIcon(endpoint === "Pickup" ? "P" : "D", color),
          draggable: true,
          zIndexOffset: 1000,
        })
          .bindPopup(createPopupContent(endpoint, location.label))
          .addTo(activeLayerGroup);
        marker.on("dragend", () => {
          const point = marker.getLatLng();
          onMapLocationSelectRef.current?.(endpoint === "Pickup" ? "pickup" : "dropoff", {
            lat: point.lat,
            lng: point.lng,
            label: location.label,
          });
        });
        allBounds.push([location.lat, location.lng]);

        const hub = corridor ? coordinates[corridor] : null;
        if (hub && corridor) {
          L.circleMarker(hub, {
            radius: 8,
            fillColor: "#f59e0b",
            color: "#fff",
            weight: 2,
            fillOpacity: 1,
          })
            .bindTooltip(`${endpoint} corridor: ${corridor}`)
            .addTo(activeLayerGroup);
          allBounds.push(hub);
        }
      }

      if (showCorridorRoute) {
        route.forEach((node, index) => {
          const point = coordinates[node];
          if (!point) return;
          L.circleMarker(point, {
            radius: 5,
            fillColor: "#10b981",
            color: "#fff",
            weight: 2,
            fillOpacity: 1,
          })
            .bindTooltip(`${index + 1}. ${node}`)
            .addTo(activeLayerGroup);
        });
      }

      if (selectionMode.endsWith("corridor") && onCorridorSelectRef.current) {
        Object.entries(coordinates).forEach(([node, point]) => {
          const marker = L.circleMarker(point, {
            radius: 6,
            fillColor: "#64748b",
            color: "#fff",
            weight: 2,
            fillOpacity: 0.9,
          })
            .bindTooltip(`Choose ${node}`)
            .addTo(activeLayerGroup);
          marker.on("click", () => onCorridorSelectRef.current?.(node));
        });
      }

      if (hubSelectionMode && onHubSelect) {
        Object.entries(coordinates).forEach(([node, point]) => {
          const isStart = node === selectedStart;
          const isEnd = node === selectedEnd;
          const marker = L.circleMarker(point, {
            radius: isStart || isEnd ? 8 : 6,
            fillColor: isStart ? "#4169e1" : isEnd ? "#1d4ed8" : "#64748b",
            color: "#fff",
            weight: 2,
            fillOpacity: 1,
          })
            .bindTooltip(
              isStart
                ? `${node} · route start`
                : isEnd
                  ? `${node} · route end`
                  : `Choose ${node}`,
            )
            .addTo(activeLayerGroup);
          marker.on("click", () => onHubSelectRef.current?.(node));
          allBounds.push(point);
        });
      }

      if (pickupLocation && dropoffLocation && allBounds.length > 1) {
        activeMap.fitBounds(L.latLngBounds(allBounds), { padding: [32, 32] });
      } else if (pickupLocation) {
        activeMap.setView(
          [pickupLocation.lat, pickupLocation.lng],
          Math.min(activeMap.getZoom(), 6),
        );
      } else if (dropoffLocation) {
        activeMap.setView(
          [dropoffLocation.lat, dropoffLocation.lng],
          Math.min(activeMap.getZoom(), 6),
        );
      } else if (showCorridorRoute && route.length > 1 && allBounds.length > 1) {
        activeMap.fitBounds(L.latLngBounds(allBounds), { padding: [32, 32] });
      } else if (hubSelectionMode && allBounds.length > 1) {
        activeMap.fitBounds(L.latLngBounds(allBounds), { padding: [32, 32] });
      }
    }

    draw(layerGroup, leafletMap).catch((error: unknown) => {
      if (cancelled) return;
      setRouteError(
        error instanceof Error ? error.message : "Could not load road directions.",
      );
    });

    return () => {
      cancelled = true;
    };
  }, [
    blockedEdge,
    coordinates,
    dropoffCorridor,
    dropoffLocation,
    dropoffRoadCorridor,
    hubSelectionMode,
    onHubSelect,
    pickupCorridor,
    pickupLocation,
    pickupRoadCorridor,
    route,
    selectionMode,
    selectedEnd,
    selectedStart,
    showCorridorRoute,
  ]);

  return (
    <div className="space-y-2">
      <div
        ref={mapContainerRef}
        className={`w-full h-96 rounded-xl border border-slate-200 overflow-hidden z-0 ${
          hubSelectionMode
            ? "cursor-pointer"
            : selectionMode === "pickup" || selectionMode === "dropoff"
              ? "cursor-crosshair"
              : ""
        }`}
        aria-label={hubSelectionMode
          ? "Map for selecting route start and end hubs"
          : "Map for selecting pickup and drop-off locations"}
      />
      {routeError && (
        <p role="alert" className="text-xs text-amber-700">
          {routeError}
        </p>
      )}
      {routeWarnings.map((warning) => (
        <p key={warning} role="status" className="text-xs text-amber-700">
          {warning} The dashed orange connector shows the offset.
        </p>
      ))}
    </div>
  );
}
