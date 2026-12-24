"use client";

import { useEffect, useRef } from "react";
import L from "leaflet";

const NODE_COORDS: Record<string, [number, number]> = {
  Kakarbhitta: [26.6436, 88.1437],
  Birtamod: [26.6448, 87.9914],
  Damak: [26.665, 87.6953],
  Itahari: [26.6637, 87.279],
  Biratnagar: [26.4525, 87.2718],
  Lahan: [26.7204, 86.4872],
  Mirchaiya: [26.8462, 86.2207],
  Bardibas: [26.9912, 85.8942],
  Janakpur: [26.7271, 85.9407],
  Nijgadh: [27.1905, 85.1305],
  Pathlaiya: [27.1639, 84.985],
  Birgunj: [27.0104, 84.8774],
  Butwal: [27.7006, 83.4484],
  Bhairahawa: [27.505, 83.448],
  Lamahi: [27.8553, 82.2934],
  Ghorahi: [28.043, 82.487],
  Kohalpur: [28.2085, 81.679],
  Nepalgunj: [28.05, 81.6167],
  Surkhet: [28.6, 81.6333],
  Dhangadhi: [28.695, 80.593],
  Mahendranagar: [28.9639, 80.177],
  Pokhara: [28.2096, 83.9856],
  Kalimati: [27.6983, 85.2989],
  Kalanki: [27.6933, 85.2816],
  Naubise: [27.7167, 85.1333],
  Dhading: [27.8667, 84.9],
  Malekhu: [27.8106, 84.8286],
  Mugling: [27.8544, 84.5608],
  Narayangadh: [27.6966, 84.4264],
  Hetauda: [27.4284, 85.0322],
  Palung: [27.6186, 85.0844],
  Banepa: [27.6324, 85.5214],
  Dhulikhel: [27.6221, 85.5428],
  Sindhuli: [27.2564, 85.9713],
  Kodari: [27.9719, 85.9619],
};

interface CorridorMapProps {
  route: string[];              // Green line: backhaul truck route
  feederRoute?: string[];         // Red line: shipper -> syndicate hub
  blockedEdge: string[] | null;
  pickupNode?: string | null;
  shipperPickupNode?: string | null;
  shipperDropoffNode?: string | null;
}

async function fetchRoadGeometry(points: [number, number][]): Promise<[number, number][]> {
  if (points.length < 2) return points;
  const coordsStr = points.map(([lat, lng]) => `${lng},${lat}`).join(";");
  const url = `https://router.project-osrm.org/route/v1/driving/${coordsStr}?overview=full&geometries=geojson`;
  try {
    const res = await fetch(url);
    const data = await res.json();
    if (data.code === "Ok" && data.routes?.[0]?.geometry?.coordinates) {
      return data.routes[0].geometry.coordinates.map(
        ([lng, lat]: [number, number]) => [lat, lng]
      );
    }
  } catch (err) {
    console.warn("OSRM fallback:", err);
  }
  return points;
}

export default function CorridorMap({
  route,
  feederRoute = [],
  blockedEdge,
  pickupNode,
  shipperPickupNode,
  shipperDropoffNode,
}: CorridorMapProps) {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const map = L.map(mapContainerRef.current).setView([27.5, 84.9], 8);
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

    let cancelled = false;

    async function draw() {
      group!.clearLayers();
      const allBounds: [number, number][] = [];

      // 1. Blocked edge (dashed dark red)
      if (blockedEdge && blockedEdge.length === 2) {
        const a = NODE_COORDS[blockedEdge[0]];
        const b = NODE_COORDS[blockedEdge[1]];
        if (a && b) {
          const blockedRoad = await fetchRoadGeometry([a, b]);
          if (cancelled) return;
          L.polyline(blockedRoad, {
            color: "#991b1b",
            weight: 6,
            dashArray: "10, 8",
          })
            .bindTooltip(`BLOCKED: ${blockedEdge[0]} ↔ ${blockedEdge[1]}`)
            .addTo(group!);
        }
      }

      // 2. Leg 1: Feeder route (SOLID RED) — Shipper brings goods to Syndicate Hub
      const feederPts = feederRoute.map((n) => NODE_COORDS[n]).filter(Boolean);
      if (feederPts.length >= 2) {
        const feederRoad = await fetchRoadGeometry(feederPts);
        if (cancelled) return;
        L.polyline(feederRoad, {
          color: "#dc2626",
          weight: 5,
          opacity: 0.95,
        })
          .bindTooltip("Bring goods here (First-mile to Syndicate Hub)")
          .addTo(group!);
        allBounds.push(...feederRoad);
      }

      // 3. Leg 2: Backhaul truck route (SOLID GREEN) — Hub to Destination
      const routePts = route.map((n) => NODE_COORDS[n]).filter(Boolean);
      if (routePts.length >= 2) {
        const backhaulRoad = await fetchRoadGeometry(routePts);
        if (cancelled) return;
        L.polyline(backhaulRoad, {
          color: "#059669",
          weight: 5,
          opacity: 0.95,
        })
          .bindTooltip("Backhaul truck route (Available space)")
          .addTo(group!);
        allBounds.push(...backhaulRoad);
      }

      if (allBounds.length > 0) {
        map!.fitBounds(L.latLngBounds(allBounds), { padding: [40, 40] });
      }

      // 4. Markers for Feeder Start (Shipper)
      if (feederRoute.length > 0) {
        const startCoord = NODE_COORDS[feederRoute[0]];
        if (startCoord) {
          L.circleMarker(startCoord, {
            radius: 9,
            fillColor: "#dc2626",
            color: "#fff",
            weight: 2,
            fillOpacity: 1,
          })
            .bindPopup(`<strong>${feederRoute[0]}</strong><br/>Shipper Origin (Start)`)
            .addTo(group!);
        }
      }

      // 5. Markers for Backhaul Route + Syndicate Hub (Amber)
      route.forEach((node, idx) => {
        const coord = NODE_COORDS[node];
        if (!coord) return;
        const isHub = pickupNode && node === pickupNode;
        const isShipperPickup = shipperPickupNode && node === shipperPickupNode;
        const isShipperDropoff = shipperDropoffNode && node === shipperDropoffNode;
        const isEnd = idx === route.length - 1;

        L.circleMarker(coord, {
          radius: isShipperPickup || isHub ? 10 : isShipperDropoff || isEnd ? 8 : 5,
          fillColor: isShipperPickup
            ? "#dc2626"
            : isShipperDropoff
              ? "#2563eb"
              : isHub
                ? "#f59e0b"
                : isEnd
                  ? "#047857"
                  : "#10b981",
          color: "#fff",
          weight: 2,
          fillOpacity: 1,
        })
          .bindPopup(
            `<strong>${node}</strong><br/>${
              isShipperPickup
                ? "Shipper Pickup"
                : isShipperDropoff
                  ? "Shipper Drop-off"
                  : isHub
                    ? "Syndicate / Transfer Hub"
                    : isEnd
                      ? "Final Destination"
                      : `Truck Stop #${idx}`
            }`
          )
          .addTo(group!);
      });
    }

    draw();
    return () => {
      cancelled = true;
    };
  }, [route, feederRoute, blockedEdge, pickupNode, shipperPickupNode, shipperDropoffNode]);

  return (
    <div
      ref={mapContainerRef}
      className="w-full h-80 rounded-xl border border-slate-200 overflow-hidden z-0"
    />
  );
}