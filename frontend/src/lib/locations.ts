export interface MapLocation {
  lat: number;
  lng: number;
  label: string;
}

export type CorridorCoordinates = Record<string, [number, number]>;

export type LocationEndpoint = "pickup" | "dropoff";

export type MapSelectionMode =
  | LocationEndpoint
  | "pickup-corridor"
  | "dropoff-corridor"
  | "none";

export interface RoadCorridorSelection {
  node: string;
  distanceKm: number;
  sourceSnapDistanceMeters: number;
  destinationSnapDistanceMeters: number;
}

interface OsrmWaypoint {
  distance: number;
  location: [number, number];
}

interface OsrmTableResponse {
  code: string;
  message?: string;
  distances?: Array<Array<number | null>>;
  sources?: OsrmWaypoint[];
  destinations?: OsrmWaypoint[];
}

let geocodingQueue: Promise<void> = Promise.resolve();
let lastGeocodingRequestAt = 0;

export async function nearestCorridorNodeByRoad(
  location: MapLocation,
  coordinates: CorridorCoordinates,
): Promise<RoadCorridorSelection | null> {
  const candidates = Object.entries(coordinates);
  if (candidates.length === 0) return null;
  const destinations = candidates
    .map(([, [latitude, longitude]]) => `${longitude},${latitude}`)
    .join(";");
  const response = await fetch(
    `https://router.project-osrm.org/table/v1/driving/${location.lng},${location.lat};${destinations}?sources=0&destinations=${candidates
      .map((_, index) => index + 1)
      .join(";")}&annotations=distance`,
    { cache: "no-store" },
  );
  if (!response.ok) {
    throw new Error(`Road-distance lookup failed (${response.status}).`);
  }

  const result: OsrmTableResponse = await response.json();
  const distances = result.distances?.[0];
  const source = result.sources?.[0];
  if (
    result.code !== "Ok" ||
    !distances ||
    !source ||
    !result.destinations ||
    result.destinations.length !== candidates.length
  ) {
    throw new Error(result.message || "Road-distance lookup returned an invalid response.");
  }

  let nearest: RoadCorridorSelection | null = null;
  candidates.forEach(([node], index) => {
    const distanceMeters = distances[index];
    const destination = result.destinations?.[index];
    if (
      distanceMeters === null ||
      distanceMeters === undefined ||
      !Number.isFinite(distanceMeters) ||
      !destination ||
      !Number.isFinite(destination.distance)
    ) {
      return;
    }

    if (!nearest || distanceMeters < nearest.distanceKm * 1000) {
      nearest = {
        node,
        distanceKm: distanceMeters / 1000,
        sourceSnapDistanceMeters: source.distance,
        destinationSnapDistanceMeters: destination.distance,
      };
    }
  });
  if (!nearest) {
    throw new Error("No road-connected corridor hub is reachable from this location.");
  }
  return nearest;
}

interface NominatimResult {
  lat: string;
  lon: string;
  display_name: string;
}

function isNominatimResult(value: unknown): value is NominatimResult {
  if (typeof value !== "object" || value === null) return false;
  const result = value as Record<string, unknown>;
  return (
    typeof result.lat === "string" &&
    typeof result.lon === "string" &&
    typeof result.display_name === "string"
  );
}

export function searchOpenStreetMapPlaces(query: string): Promise<MapLocation[]> {
  const search = geocodingQueue.then(async () => {
    const delay = Math.max(0, 1000 - (Date.now() - lastGeocodingRequestAt));
    if (delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    lastGeocodingRequestAt = Date.now();

    const params = new URLSearchParams({
      q: query,
      format: "jsonv2",
      countrycodes: "np",
      limit: "5",
    });
    const response = await fetch(
      `https://nominatim.openstreetmap.org/search?${params.toString()}`,
      { headers: { "Accept-Language": "en" }, cache: "no-store" },
    );
    if (!response.ok) {
      throw new Error(`Place search failed (${response.status}). Please try again.`);
    }

    const results: unknown = await response.json();
    if (!Array.isArray(results)) {
      throw new Error("Place search returned an invalid response.");
    }
    const locations = results.filter(isNominatimResult).flatMap((result) => {
      const lat = Number(result.lat);
      const lng = Number(result.lon);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < 26.3 ||
        lat > 30.5 ||
        lng < 80 ||
        lng > 88.3
      ) {
        return [];
      }
      return [{ lat, lng, label: result.display_name }];
    });
    return Array.from(
      new Map(
        locations.map((location) => [
          location.label.trim().toLocaleLowerCase(),
          location,
        ]),
      ).values(),
    );
  });

  geocodingQueue = search.then(
    () => undefined,
    () => undefined,
  );
  return search;
}
