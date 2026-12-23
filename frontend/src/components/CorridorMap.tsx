"use client";

import { useEffect, useRef } from "react";
import L from "leaflet";

// Approximate lat/lng coordinates for Nepal highway corridor nodes
const NODE_COORDS: Record<string, [number, number]> = {
  Kalimati: [27.6983, 85.2989],
  Naubise: [27.7167, 85.1333],
  Dhading: [27.8667, 84.9],
  Malekhu: [27.8106, 84.8286],
  Mugling: [27.8544, 84.5608],
  Narayangadh: [27.6966, 84.4264],
  Hetauda: [27.4284, 85.0322],
  Palung: [27.6186, 85.0844],
  Pokhara: [28.2096, 83.9856],
  Banepa: [27.6324, 85.5214],
  Dhulikhel: [27.6221, 85.5428],
  Sindhuli: [27.2564, 85.9713],
  Bardibas: [26.9912, 85.8942],
  Kodari: [27.9719, 85.9619],
};

interface CorridorMapProps {
  route: string[];
  blockedEdge: string[] | null;
}

export default function CorridorMap({ route, blockedEdge }: CorridorMapProps) {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const map = L.map(mapContainerRef.current).setView([27.7, 84.9], 9);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
    }).addTo(map);

    mapRef.current = map;
    layerGroupRef.current = L.layerGroup().addTo(map);

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const group = layerGroupRef.current;
    const map = mapRef.current;
    if (!group || !map) return;

    group.clearLayers();

    // 1. Draw the blocked road segment in dashed red
    if (blockedEdge && blockedEdge.length === 2) {
      const a = NODE_COORDS[blockedEdge[0]];
      const b = NODE_COORDS[blockedEdge[1]];
      if (a && b) {
        L.polyline([a, b], {
          color: "#dc2626",
          weight: 5,
          dashArray: "8, 8",
        })
          .bindTooltip(`BLOCKED: ${blockedEdge[0]} ↔ ${blockedEdge[1]}`)
          .addTo(group);
      }
    }

    // 2. Draw the matched driver's route in emerald green
    const routePoints: [number, number][] = route
      .map((node) => NODE_COORDS[node])
      .filter(Boolean);

    if (routePoints.length >= 2) {
      const polyline = L.polyline(routePoints, {
        color: "#059669",
        weight: 6,
        opacity: 0.9,
      }).addTo(group);

      map.fitBounds(polyline.getBounds(), { padding: [40, 40] });
    }

    // 3. Draw markers for every stop along the route
    route.forEach((node, idx) => {
      const coord = NODE_COORDS[node];
      if (!coord) return;

      const isStart = idx === 0;
      const isEnd = idx === route.length - 1;

      L.circleMarker(coord, {
        radius: isStart || isEnd ? 8 : 5,
        fillColor: isStart ? "#2563eb" : isEnd ? "#dc2626" : "#059669",
        color: "#ffffff",
        weight: 2,
        fillOpacity: 1,
      })
        .bindPopup(
          `<strong>${node}</strong><br/>${
            isStart ? "Start" : isEnd ? "Destination" : `Stop #${idx}`
          }`
        )
        .addTo(group);
    });
  }, [route, blockedEdge]);

  return (
    <div
      ref={mapContainerRef}
      className="w-full h-80 rounded-xl border border-slate-200 overflow-hidden z-0"
    />
  );
}