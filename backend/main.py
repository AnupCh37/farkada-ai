import asyncio
from datetime import date, datetime, timezone
import json
import re
import sqlite3
from typing import Literal, Optional
from uuid import uuid4
from fastapi import FastAPI, HTTPException, Depends
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.auth import (
    authenticate_user,
    create_access_token,
    database_connection,
    get_current_user,
    get_registered_user,
    initialize_database,
    register_user,
)
from app.backhaul import (
    get_request_capacity,
    get_trip_capacity,
    request_matches_trip,
    route_contains_segment,
)
from app.backhaul_ai import (
    COST_ASSUMPTIONS,
    DEFAULT_WAIT_HOURS,
    build_demand_features,
    build_eta_features,
    build_match_features,
    estimate_rate_floor,
    load_backhaul_models,
    predict_eta_hours,
    predict_match_score,
    predict_weekly_demand,
    route_distance_km,
)
from app.events import event_hub
from app.graph import (
    ROAD_GRAPH,
    ROAD_NODE_COORDINATES,
    nearest_road_node,
    shortest_path,
)
from app.matcher import find_best_driver
from app.route_planner import plan_trip_route

app = FastAPI(title="Farkada AI API")

# Allow your Next.js frontend to call this API
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Global state for live roadblock simulation
BLOCKED_EDGE: Optional[tuple] = None


class ShipperMatchRequest(BaseModel):
    shipper_id: str = "SHP-NEW"
    weight: float
    category: Literal[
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
    ]
    item_description: str = Field(min_length=1, max_length=120)
    start: str
    end: str


class DisruptionRequest(BaseModel):
    node_a: Optional[str] = None
    node_b: Optional[str] = None


class LoginRequest(BaseModel):
    email: str
    password: str


class RegistrationRequest(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=8)
    password_confirmation: str = Field(min_length=8)
    role: Literal["shipper", "driver"]
    name: str = Field(min_length=1, max_length=120)
    phone: str = Field(min_length=1, max_length=40)
    vehicle_id: Optional[str] = None
    load_limit: Optional[float] = Field(default=None, gt=0)
    license_number: Optional[str] = None
    pan_number: str = Field(min_length=1, max_length=80)


class TripCreate(BaseModel):
    driver_id: str
    start: str
    end: str
    departure_date: date


class MapLocation(BaseModel):
    lat: float = Field(ge=26.3, le=30.5)
    lng: float = Field(ge=80.0, le=88.3)
    label: str = Field(min_length=1, max_length=200)


class TripLocationUpdate(BaseModel):
    latitude: float = Field(ge=26.3, le=30.5)
    longitude: float = Field(ge=80.0, le=88.3)
    accuracy_meters: Optional[float] = Field(default=None, ge=0, le=50000)


class TransportRequestCreate(BaseModel):
    shipper_name: str = Field(default="Shipper", min_length=1, max_length=120)
    start: Optional[str] = None
    end: Optional[str] = None
    start_location: Optional[MapLocation] = None
    end_location: Optional[MapLocation] = None
    pickup_corridor: Optional[str] = None
    dropoff_corridor: Optional[str] = None
    weight: float = Field(gt=0)
    category: Literal[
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
    ]
    item_description: str = Field(min_length=1, max_length=120)
    departure_date: date


class SelectDriverRequest(BaseModel):
    trip_id: str = Field(min_length=1)


TRIP_SELECT = """
SELECT t.trip_id, t.driver_user_id, u.driver_id, t.start, t.end,
    t.route_json, t.stop_order_json, t.departure_date, t.starting_weight, t.max_weight,
    t.status, t.created_at, t.updated_at
FROM trips t
JOIN users u ON u.id = t.driver_user_id
"""

REQUEST_SELECT = """
SELECT r.request_id, r.shipper_user_id, u.name, u.shipper_id, r.trip_id,
    r.start, r.end, r.start_lat, r.start_lng, r.start_label,
    r.end_lat, r.end_lng, r.end_label,
    r.route_json, r.weight, r.category, r.item_description,
    r.departure_date, r.status, r.picked_up_at, r.delivered_at,
    r.created_at, r.updated_at, assigned_driver.driver_id AS assigned_driver_id
FROM transport_requests r
JOIN users u ON u.id = r.shipper_user_id
LEFT JOIN trips t ON t.trip_id = r.trip_id
LEFT JOIN users assigned_driver ON assigned_driver.id = t.driver_user_id
"""


def _require_account(current_user: dict, role: str) -> dict:
    account = get_registered_user(current_user.get("sub", ""))
    if not account or account["role"] != role:
        raise HTTPException(
            status_code=403,
            detail=f"A registered {role} account is required.",
        )
    return account


def _trip_from_row(row: sqlite3.Row) -> dict:
    return {
        "trip_id": row["trip_id"],
        "driver_user_id": row["driver_user_id"],
        "driver_id": row["driver_id"],
        "start": row["start"],
        "end": row["end"],
        "route": json.loads(row["route_json"]),
        "stop_order": json.loads(row["stop_order_json"]),
        "departure_date": row["departure_date"],
        "starting_weight": row["starting_weight"],
        "max_weight": row["max_weight"],
        "status": row["status"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _request_from_row(row: sqlite3.Row) -> dict:
    return {
        "request_id": row["request_id"],
        "shipper_user_id": row["shipper_user_id"],
        "shipper_name": row["name"],
        "shipper_id": row["shipper_id"],
        "trip_id": row["trip_id"],
        "start": row["start"],
        "end": row["end"],
        "start_location": (
            {
                "lat": row["start_lat"],
                "lng": row["start_lng"],
                "label": row["start_label"],
            }
            if row["start_lat"] is not None
            else None
        ),
        "end_location": (
            {
                "lat": row["end_lat"],
                "lng": row["end_lng"],
                "label": row["end_label"],
            }
            if row["end_lat"] is not None
            else None
        ),
        "route": json.loads(row["route_json"]),
        "weight": row["weight"],
        "category": row["category"],
        "item_description": row["item_description"],
        "departure_date": row["departure_date"],
        "status": row["status"],
        "picked_up_at": row["picked_up_at"],
        "delivered_at": row["delivered_at"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "assigned_driver_id": row["assigned_driver_id"],
    }


def _public_trip(trip: dict) -> dict:
    return {key: value for key, value in trip.items() if key != "driver_user_id"}


def _public_request(request: dict) -> dict:
    return {
        key: value for key, value in request.items() if key != "shipper_user_id"
    }


def _get_trip(connection: sqlite3.Connection, trip_id: str) -> Optional[dict]:
    row = connection.execute(
        TRIP_SELECT + " WHERE t.trip_id = ?", (trip_id,)
    ).fetchone()
    return _trip_from_row(row) if row else None


def _get_request(connection: sqlite3.Connection, request_id: str) -> Optional[dict]:
    row = connection.execute(
        REQUEST_SELECT + " WHERE r.request_id = ?", (request_id,)
    ).fetchone()
    return _request_from_row(row) if row else None


def _get_trip_requests(connection: sqlite3.Connection, trip_id: str) -> list[dict]:
    rows = connection.execute(
        REQUEST_SELECT + " WHERE r.trip_id = ? ORDER BY r.created_at",
        (trip_id,),
    ).fetchall()
    return [_request_from_row(row) for row in rows]


def _get_trip_capacity(connection: sqlite3.Connection, trip: dict) -> dict:
    return _public_trip(
        get_trip_capacity(trip, _get_trip_requests(connection, trip["trip_id"]))
    )


def _latest_trip_location(
    connection: sqlite3.Connection, trip_id: str
) -> Optional[dict]:
    row = connection.execute(
        """
        SELECT latitude, longitude, accuracy_meters, updated_at
        FROM trip_live_locations WHERE trip_id = ?
        """,
        (trip_id,),
    ).fetchone()
    if not row:
        return None
    return {
        "lat": row["latitude"],
        "lng": row["longitude"],
        "accuracy_meters": row["accuracy_meters"],
        "updated_at": row["updated_at"],
    }


def _route_start_node(connection: sqlite3.Connection, trip: dict) -> str:
    if trip["status"] == "active":
        location = _latest_trip_location(connection, trip["trip_id"])
        if location:
            return nearest_road_node(location["lat"], location["lng"])
    return trip["start"]


def _request_capacity_for_plan(
    trip: dict,
    requests: list[dict],
    candidate: dict,
    stop_order: list[dict[str, str]],
) -> float:
    requests_by_id = {request["request_id"]: request for request in requests}
    requests_by_id[candidate["request_id"]] = candidate
    current_load = trip["starting_weight"] + sum(
        request["weight"]
        for request in requests
        if request["trip_id"] == trip["trip_id"]
        and request["status"] == "in_transit"
    )
    candidate_onboard = False
    available = float("inf")
    for stop in stop_order:
        request = requests_by_id.get(stop["request_id"])
        if not request:
            continue
        if stop["request_id"] == candidate["request_id"]:
            if stop["action"] == "pickup":
                candidate_onboard = True
            else:
                candidate_onboard = False
        elif stop["action"] == "pickup" and request["status"] == "accepted":
            current_load += request["weight"]
        elif stop["action"] == "dropoff" and request["status"] in (
            "accepted",
            "in_transit",
        ):
            current_load -= request["weight"]
        if candidate_onboard:
            available = min(available, trip["max_weight"] - current_load)
    return max(0, available if available != float("inf") else 0)


def _request_matches_published_trip(request: dict, trip: dict) -> bool:
    _, published_route = shortest_path(
        trip["start"],
        trip["end"],
        blocked_edge=BLOCKED_EDGE,
    )
    return bool(
        published_route
        and request_matches_trip(request, {**trip, "route": published_route})
    )


def _plan_request_for_trip(
    connection: sqlite3.Connection,
    trip: dict,
    assigned_requests: list[dict],
    candidate: dict,
) -> Optional[dict]:
    if trip["status"] == "planned" and not _request_matches_published_trip(
        candidate, trip
    ):
        return None
    route_plan = plan_trip_route(
        _route_start_node(connection, trip),
        trip["end"],
        trip.get("stop_order", []),
        assigned_requests,
        candidate,
        blocked_edge=BLOCKED_EDGE,
    )
    if route_plan is None:
        return None
    route, stop_order = route_plan
    request_capacity = _request_capacity_for_plan(
        trip,
        assigned_requests,
        candidate,
        stop_order,
    )
    return {
        "route": route,
        "stop_order": stop_order,
        "request_capacity": request_capacity,
        "can_accept": request_capacity >= candidate["weight"],
    }


def _trip_subscriber_ids(
    connection: sqlite3.Connection, trip: dict
) -> set[int]:
    shipper_ids = {
        row[0]
        for row in connection.execute(
            """
            SELECT DISTINCT shipper_user_id
            FROM transport_requests
            WHERE trip_id = ? AND status != 'cancelled'
            """,
            (trip["trip_id"],),
        ).fetchall()
    }
    shipper_ids.add(trip["driver_user_id"])
    return shipper_ids


def _tracking_route_points(
    trip: dict,
    requests: list[dict],
    current_location: Optional[dict],
    visible_request_id: Optional[str] = None,
) -> list[dict]:
    request_by_id = {request["request_id"]: request for request in requests}
    points = []
    if trip["status"] == "active" and current_location:
        points.append({
            "key": "driver-current",
            "type": "driver",
            "label": "Driver location",
            "lat": current_location["lat"],
            "lng": current_location["lng"],
        })
    else:
        start_lat, start_lng = ROAD_NODE_COORDINATES[trip["start"]]
        points.append({
            "key": "trip-start",
            "type": "start",
            "label": trip["start"],
            "lat": start_lat,
            "lng": start_lng,
        })

    stop_order = trip.get("stop_order", [])
    if not stop_order:
        route_plan = plan_trip_route(
            trip["start"],
            trip["end"],
            [],
            requests,
            blocked_edge=BLOCKED_EDGE,
        )
        if route_plan:
            stop_order = route_plan[1]

    for index, stop in enumerate(stop_order):
        request = request_by_id.get(stop["request_id"])
        if not request:
            continue
        is_historical = trip["status"] in ("completed", "cancelled")
        if not is_historical:
            if request["status"] == "delivered":
                continue
            if stop["action"] == "pickup" and request["status"] != "accepted":
                continue
            if stop["action"] == "dropoff" and request["status"] not in (
                "accepted",
                "in_transit",
            ):
                continue

        is_pickup = stop["action"] == "pickup"
        location = request["start_location"] if is_pickup else request["end_location"]
        node = request["start"] if is_pickup else request["end"]
        is_visible_request = (
            visible_request_id is None or request["request_id"] == visible_request_id
        )
        if not is_visible_request:
            location = None
        if location:
            latitude, longitude = location["lat"], location["lng"]
            place_label = location["label"]
        else:
            latitude, longitude = ROAD_NODE_COORDINATES[node]
            place_label = node
        if not is_visible_request:
            place_label = "Route stop"
        points.append({
            "key": (
                f"{stop['request_id']}-{stop['action']}-{index}"
                if is_visible_request
                else f"route-stop-{index}"
            ),
            "type": stop["action"],
            "label": f"{'Pickup' if is_pickup else 'Drop-off'} · {place_label}",
            "lat": latitude,
            "lng": longitude,
            "request_id": (
                request["request_id"]
                if is_visible_request
                else None
            ),
        })

    end_lat, end_lng = ROAD_NODE_COORDINATES[trip["end"]]
    points.append({
        "key": "trip-end",
        "type": "end",
        "label": trip["end"],
        "lat": end_lat,
        "lng": end_lng,
    })
    return points


def _static_request_route_points(request: dict) -> list[dict]:
    points = []
    start_hub = ROAD_NODE_COORDINATES[request["start"]]
    end_hub = ROAD_NODE_COORDINATES[request["end"]]
    start_location = request["start_location"]
    end_location = request["end_location"]
    if start_location:
        points.append({
            "key": "shipment-pickup",
            "type": "pickup",
            "label": start_location["label"],
            "lat": start_location["lat"],
            "lng": start_location["lng"],
        })
    points.append({
        "key": "shipment-start-hub",
        "type": "start",
        "label": request["start"],
        "lat": start_hub[0],
        "lng": start_hub[1],
    })
    if request["status"] != "pending":
        for index, node in enumerate(request["route"][1:-1], start=1):
            latitude, longitude = ROAD_NODE_COORDINATES[node]
            points.append({
                "key": f"shipment-route-{index}",
                "type": "route",
                "label": node,
                "lat": latitude,
                "lng": longitude,
            })
    points.append({
        "key": "shipment-end-hub",
        "type": "end",
        "label": request["end"],
        "lat": end_hub[0],
        "lng": end_hub[1],
    })
    if end_location:
        points.append({
            "key": "shipment-dropoff",
            "type": "dropoff",
            "label": end_location["label"],
            "lat": end_location["lat"],
            "lng": end_location["lng"],
        })
    return points


def _matching_trips(connection: sqlite3.Connection, request: dict) -> list[dict]:
    rows = connection.execute(
        TRIP_SELECT
        + """
        WHERE t.departure_date = ?
          AND t.status IN ('planned', 'active')
        ORDER BY t.created_at
        """,
        (request["departure_date"],),
    ).fetchall()
    matches = []
    for row in rows:
        trip = _trip_from_row(row)
        requests = _get_trip_requests(connection, trip["trip_id"])
        capacity = get_request_capacity(trip, request, requests)
        if trip["status"] == "planned":
            if not _request_matches_published_trip(request, trip):
                continue
            plan = _plan_request_for_trip(connection, trip, requests, request)
            if not plan:
                continue
            request_capacity = min(capacity, plan["request_capacity"])
            can_accept = request_capacity >= request["weight"]
        else:
            plan = _plan_request_for_trip(connection, trip, requests, request)
            if not plan:
                continue
            request_capacity = plan["request_capacity"]
            can_accept = plan["can_accept"]
        matches.append({
            **_public_trip(get_trip_capacity(trip, requests)),
            "request_capacity": request_capacity,
            "can_accept": can_accept,
        })
    matches.sort(key=lambda trip: (not trip["can_accept"], -trip["request_capacity"]))
    return matches


def _waiting_driver_offers(
    connection: sqlite3.Connection, request: dict
) -> list[dict]:
    rows = connection.execute(
        """
        SELECT offer.trip_id, offer.created_at, trip.departure_date, driver.driver_id
        FROM request_driver_offers AS offer
        JOIN trips AS trip ON trip.trip_id = offer.trip_id
        JOIN users AS driver ON driver.id = trip.driver_user_id
        WHERE offer.request_id = ?
        ORDER BY offer.created_at, trip.trip_id
        """,
        (request["request_id"],),
    ).fetchall()
    offers = []
    for row in rows:
        trip = _get_trip(connection, row["trip_id"])
        if not trip:
            continue
        plan = _plan_request_for_trip(
            connection,
            trip,
            _get_trip_requests(connection, trip["trip_id"]),
            request,
        )
        offers.append({
            "trip_id": trip["trip_id"],
            "driver_id": row["driver_id"],
            "departure_date": row["departure_date"],
            "route": plan["route"] if plan else trip["route"],
            "request_capacity": plan["request_capacity"] if plan else 0,
            "can_select": bool(plan and plan["can_accept"]),
            "created_at": row["created_at"],
        })
    return offers


def _has_driver_offer(
    connection: sqlite3.Connection, request_id: str, trip_id: str
) -> bool:
    return connection.execute(
        """
        SELECT 1 FROM request_driver_offers
        WHERE request_id = ? AND trip_id = ?
        """,
        (request_id, trip_id),
    ).fetchone() is not None


def _request_offer_driver_user_ids(
    connection: sqlite3.Connection, request_id: str
) -> set[int]:
    rows = connection.execute(
        """
        SELECT DISTINCT trip.driver_user_id
        FROM request_driver_offers AS offer
        JOIN trips AS trip ON trip.trip_id = offer.trip_id
        WHERE offer.request_id = ?
        """,
        (request_id,),
    ).fetchall()
    return {row["driver_user_id"] for row in rows}


def _request_offer_driver_user_ids_for_trip(
    connection: sqlite3.Connection, trip_id: str
) -> set[int]:
    rows = connection.execute(
        """
        SELECT DISTINCT trip.driver_user_id
        FROM request_driver_offers AS offer
        JOIN trips AS trip ON trip.trip_id = offer.trip_id
        WHERE offer.trip_id = ?
        """,
        (trip_id,),
    ).fetchall()
    return {row["driver_user_id"] for row in rows}


def _matching_driver_user_ids(
    connection: sqlite3.Connection, request: dict
) -> list[int]:
    rows = connection.execute(
        TRIP_SELECT
        + """
        WHERE t.departure_date = ?
          AND t.status IN ('planned', 'active')
        """,
        (request["departure_date"],),
    ).fetchall()
    drivers = []
    for trip in (_trip_from_row(row) for row in rows):
        assigned_requests = _get_trip_requests(connection, trip["trip_id"])
        plan = _plan_request_for_trip(connection, trip, assigned_requests, request)
        if plan and plan["can_accept"]:
            drivers.append(trip["driver_user_id"])
    return drivers


def _pending_shipper_ids_for_trip(
    connection: sqlite3.Connection, trip: dict
) -> list[int]:
    rows = connection.execute(
        REQUEST_SELECT
        + """
        WHERE r.status = 'pending'
          AND r.departure_date = ?
        """,
        (trip["departure_date"],),
    ).fetchall()
    return [
        request["shipper_user_id"]
        for request in (_request_from_row(row) for row in rows)
        if (
            (plan := _plan_request_for_trip(
                connection,
                trip,
                _get_trip_requests(connection, trip["trip_id"]),
                request,
            ))
            and plan["can_accept"]
        )
    ]


def find_syndicate_match(
    req: ShipperMatchRequest, drivers: list, blocked_edge: Optional[tuple] = None
):
    """
    Fallback when no truck runs directly through the shipper's start location.
    Only suggests a syndicate/hub transfer if the feeder trip is genuinely
    SHORTER than driving directly from start -> end.
    """
    direct_dist, direct_path = shortest_path(
        req.start, req.end, blocked_edge=blocked_edge
    )
    if not direct_path or direct_dist == float("inf"):
        return None

    best_option = None
    best_feeder_dist = float("inf")

    for drv in drivers:
        remaining = drv["max_weight"] - drv["current_weight"]
        if remaining < req.weight:
            continue

        _, drv_route = shortest_path(
            drv["start"], drv["end"], blocked_edge=blocked_edge
        )
        if not drv_route or req.end not in drv_route:
            continue

        end_idx = drv_route.index(req.end)
        # Candidate pickup hubs are stops BEFORE the destination
        candidate_hubs = drv_route[:end_idx]

        for hub in candidate_hubs:
            feeder_dist, feeder_path = shortest_path(
                req.start, hub, blocked_edge=blocked_edge
            )

            # Skip nonsensical hubs that pass THROUGH the destination
            if not feeder_path or req.end in feeder_path:
                continue

            # Skip if feeding to the hub is longer than (or >= 85% of) going direct
            if feeder_dist >= direct_dist * 0.85:
                continue

            if feeder_dist < best_feeder_dist:
                best_feeder_dist = feeder_dist
                weight_fit_pct = round((req.weight / remaining) * 100, 1)
                best_option = {
                    "match": {
                        "driver_id": drv["driver_id"],
                        "driver_route": drv_route,
                        "on_exact_route": False,
                        "detour_km": 0,
                        "weight_fit_pct": weight_fit_pct,
                        "match_score": round(max(0.1, 0.9 - (feeder_dist / 500)), 3),
                    },
                    "recommended_drop_off": {
                        "hub": hub,
                        "distance_from_shipper_km": round(feeder_dist, 1),
                        "on_exact_corridor": False,
                        "feeder_route": feeder_path,
                        "backhaul_route": drv_route[drv_route.index(hub) :],
                    },
                }

    return best_option


@app.get("/")
def root():
    return {"status": "ok", "service": "Farkada AI Backend"}


@app.get("/api/events")
async def subscribe_to_events(current_user: dict = Depends(get_current_user)):
    account = get_registered_user(current_user.get("sub", ""))
    if not account:
        raise HTTPException(status_code=401, detail="A registered account is required.")

    async def stream_events():
        subscription = event_hub.subscribe(account["id"])
        try:
            yield "event: connected\ndata: {}\n\n"
            while True:
                token_expires_in = current_user["exp"] - datetime.now(
                    timezone.utc
                ).timestamp()
                if token_expires_in <= 0:
                    return
                try:
                    await asyncio.wait_for(
                        subscription.queue.get(),
                        timeout=min(20, token_expires_in),
                    )
                    yield "event: data_changed\ndata: {}\n\n"
                except asyncio.TimeoutError:
                    if token_expires_in <= 20:
                        return
                    yield ": keep-alive\n\n"
        finally:
            event_hub.unsubscribe(subscription)

    return StreamingResponse(
        stream_events(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/api/corridor")
def get_corridor():
    return {
        "nodes": list(ROAD_GRAPH.keys()),
        "graph": ROAD_GRAPH,
        "coordinates": ROAD_NODE_COORDINATES,
        "blocked_edge": list(BLOCKED_EDGE) if BLOCKED_EDGE else None,
    }


@app.get("/api/drivers")
def get_drivers(current_user: dict = Depends(get_current_user)):
    driver = _require_account(current_user, "driver")
    return [{
        "driver_id": driver["driver_id"],
        "current_weight": 0,
        "max_weight": driver["load_limit"],
        "name": driver["name"],
        "vehicle_id": driver["vehicle_id"],
        "start": "",
        "end": "",
    }]


@app.get("/api/trips")
def get_trips(current_user: dict = Depends(get_current_user)):
    driver = _require_account(current_user, "driver")
    initialize_database()
    with database_connection() as connection:
        rows = connection.execute(
            TRIP_SELECT + " WHERE t.driver_user_id = ? ORDER BY t.created_at DESC",
            (driver["id"],),
        ).fetchall()
        return [
            _get_trip_capacity(connection, _trip_from_row(row))
            for row in rows
        ]


@app.get("/api/trips/{trip_id}/tracking")
def get_trip_tracking(
    trip_id: str,
    current_user: dict = Depends(get_current_user),
):
    driver = _require_account(current_user, "driver")
    initialize_database()
    with database_connection() as connection:
        trip = _get_trip(connection, trip_id)
        if not trip or trip["driver_user_id"] != driver["id"]:
            raise HTTPException(status_code=404, detail="Trip not found.")
        requests = _get_trip_requests(connection, trip_id)
        location = (
            _latest_trip_location(connection, trip_id)
            if trip["status"] == "active"
            else None
        )
        return {
            "trip": _get_trip_capacity(connection, trip),
            "requests": [_public_request(request) for request in requests],
            "current_location": location,
            "route_points": _tracking_route_points(trip, requests, location),
        }


@app.post("/api/trips/{trip_id}/location")
def update_trip_location(
    trip_id: str,
    location_update: TripLocationUpdate,
    current_user: dict = Depends(get_current_user),
):
    driver = _require_account(current_user, "driver")
    initialize_database()
    with database_connection() as connection:
        connection.execute("BEGIN IMMEDIATE")
        trip = _get_trip(connection, trip_id)
        if not trip or trip["driver_user_id"] != driver["id"]:
            raise HTTPException(status_code=404, detail="Trip not found.")
        if trip["status"] != "active":
            raise HTTPException(
                status_code=409,
                detail="Location can only be shared while the trip is active.",
            )
        connection.execute(
            """
            INSERT INTO trip_live_locations (
                trip_id, latitude, longitude, accuracy_meters, updated_at
            ) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(trip_id) DO UPDATE SET
                latitude = excluded.latitude,
                longitude = excluded.longitude,
                accuracy_meters = excluded.accuracy_meters,
                updated_at = CURRENT_TIMESTAMP
            """,
            (
                trip_id,
                location_update.latitude,
                location_update.longitude,
                location_update.accuracy_meters,
            ),
        )
        location = _latest_trip_location(connection, trip_id)
        recipients = _trip_subscriber_ids(connection, trip)
    event_hub.publish(recipients)
    return location


@app.post("/api/trips")
def create_trip(
    req: TripCreate,
    current_user: dict = Depends(get_current_user),
):
    driver = _require_account(current_user, "driver")
    if req.driver_id != driver["driver_id"]:
        raise HTTPException(status_code=403, detail="You can only publish your own trips.")
    if req.departure_date < date.today():
        raise HTTPException(status_code=400, detail="Departure date cannot be in the past.")
    if req.start == req.end:
        raise HTTPException(status_code=400, detail="Start and destination cannot be the same.")

    _, route = shortest_path(req.start, req.end, blocked_edge=BLOCKED_EDGE)
    if not route:
        raise HTTPException(status_code=400, detail="No available road route for these stops.")

    trip = {
        "trip_id": f"TRIP-{uuid4().hex[:8].upper()}",
        "driver_user_id": driver["id"],
        "driver_id": driver["driver_id"],
        "start": req.start,
        "end": req.end,
        "route": route,
        "stop_order": [],
        "departure_date": req.departure_date.isoformat(),
        "starting_weight": 0,
        "max_weight": driver["load_limit"],
        "status": "planned",
    }
    initialize_database()
    with database_connection() as connection:
        connection.execute(
            """
            INSERT INTO trips (
                trip_id, driver_user_id, start, end, route_json, stop_order_json,
                departure_date, starting_weight, max_weight, status
            ) VALUES (?, ?, ?, ?, ?, '[]', ?, ?, ?, ?)
            """,
            (
                trip["trip_id"],
                driver["id"],
                trip["start"],
                trip["end"],
                json.dumps(route),
                trip["departure_date"],
                trip["starting_weight"],
                trip["max_weight"],
                trip["status"],
            ),
        )
        result = _get_trip_capacity(connection, trip)
        shipper_user_ids = _pending_shipper_ids_for_trip(connection, trip)
    event_hub.publish([driver["id"], *shipper_user_ids])
    return result


@app.get("/api/requests")
def get_transport_requests(current_user: dict = Depends(get_current_user)):
    shipper = _require_account(current_user, "shipper")
    initialize_database()
    with database_connection() as connection:
        rows = connection.execute(
            REQUEST_SELECT
            + " WHERE r.shipper_user_id = ? ORDER BY r.created_at DESC",
            (shipper["id"],),
        ).fetchall()
        requests = [_request_from_row(row) for row in rows]
        return [
            {
                **_public_request(request),
                "waiting_offers": (
                    _waiting_driver_offers(connection, request)
                    if request["status"] == "pending"
                    else []
                ),
            }
            for request in requests
        ]


@app.get("/api/requests/{request_id}")
def get_transport_request(
    request_id: str,
    current_user: dict = Depends(get_current_user),
):
    shipper = _require_account(current_user, "shipper")
    initialize_database()
    with database_connection() as connection:
        request = _get_request(connection, request_id)
        if not request or request["shipper_user_id"] != shipper["id"]:
            raise HTTPException(status_code=404, detail="Transport request not found.")
        trip = _get_trip(connection, request["trip_id"]) if request["trip_id"] else None
        return {
            "request": _public_request(request),
            "trip": _get_trip_capacity(connection, trip) if trip else None,
            "waiting_offers": (
                _waiting_driver_offers(connection, request)
                if request["status"] == "pending"
                else []
            ),
        }


@app.get("/api/requests/{request_id}/tracking")
def get_request_tracking(
    request_id: str,
    current_user: dict = Depends(get_current_user),
):
    shipper = _require_account(current_user, "shipper")
    initialize_database()
    with database_connection() as connection:
        request = _get_request(connection, request_id)
        if not request or request["shipper_user_id"] != shipper["id"]:
            raise HTTPException(status_code=404, detail="Transport request not found.")
        trip = _get_trip(connection, request["trip_id"]) if request["trip_id"] else None
        if not trip:
            return {
                "request": _public_request(request),
                "trip": None,
                "waiting_offers": (
                    _waiting_driver_offers(connection, request)
                    if request["status"] == "pending"
                    else []
                ),
                "current_location": None,
                "route_points": _static_request_route_points(request),
            }
        trip_requests = _get_trip_requests(connection, trip["trip_id"])
        shipment_is_active = (
            trip["status"] == "active"
            and request["status"] in ("accepted", "in_transit")
        )
        location = (
            _latest_trip_location(connection, trip["trip_id"])
            if shipment_is_active
            else None
        )
        route_points = (
            _tracking_route_points(
                trip,
                trip_requests,
                location,
                visible_request_id=request_id,
            )
            if shipment_is_active
            else _static_request_route_points(request)
        )
        return {
            "request": _public_request(request),
            "trip": {
                key: value
                for key, value in _public_trip(trip).items()
                if key != "stop_order"
            },
            "current_location": location,
            "route_points": route_points,
        }


@app.post("/api/requests")
def create_transport_request(
    req: TransportRequestCreate,
    current_user: dict = Depends(get_current_user),
):
    shipper = get_registered_user(current_user["sub"])
    if not shipper or shipper["role"] != "shipper" or not shipper["shipper_id"]:
        raise HTTPException(
            status_code=403, detail="A registered shipper account is required."
        )
    if req.departure_date < date.today():
        raise HTTPException(status_code=400, detail="Departure date cannot be in the past.")
    has_map_location = req.start_location is not None or req.end_location is not None
    if has_map_location and (req.start_location is None or req.end_location is None):
        raise HTTPException(
            status_code=400,
            detail="Choose both a pickup and a drop-off location.",
        )
    if has_map_location:
        start = req.pickup_corridor or req.start
        end = req.dropoff_corridor or req.end
        if start is None or end is None:
            raise HTTPException(
                status_code=400,
                detail="Select a road-connected corridor hub for pickup and drop-off.",
            )
    else:
        start = req.pickup_corridor or req.start
        end = req.dropoff_corridor or req.end
    if start is None or end is None:
        raise HTTPException(
            status_code=400,
            detail="Choose pickup and drop-off locations.",
        )
    if start not in ROAD_GRAPH or end not in ROAD_GRAPH:
        raise HTTPException(
            status_code=400,
            detail="Choose a valid corridor or hub for each location.",
        )
    if start == end:
        raise HTTPException(
            status_code=400,
            detail="Pickup and drop-off must connect to different corridor stops.",
        )
    if not req.item_description.strip():
        raise HTTPException(status_code=400, detail="Item description cannot be empty.")
    _, route = shortest_path(start, end, blocked_edge=BLOCKED_EDGE)
    if not route:
        raise HTTPException(status_code=400, detail="No available road route for these stops.")

    request = {
        "request_id": f"REQ-{uuid4().hex[:8].upper()}",
        "shipper_user_id": shipper["id"],
        "shipper_name": shipper["name"],
        "shipper_id": shipper["shipper_id"],
        "start": start,
        "end": end,
        "start_location": (
            req.start_location.model_dump() if req.start_location else None
        ),
        "end_location": (
            req.end_location.model_dump() if req.end_location else None
        ),
        "route": route,
        "weight": req.weight,
        "category": req.category,
        "item_description": req.item_description.strip(),
        "departure_date": req.departure_date.isoformat(),
        "status": "pending",
        "trip_id": None,
    }
    initialize_database()
    with database_connection() as connection:
        connection.execute(
            """
            INSERT INTO transport_requests (
                request_id, shipper_user_id, trip_id, start, end,
                start_lat, start_lng, start_label, end_lat, end_lng, end_label,
                route_json, weight, category, item_description, departure_date, status
            ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
            """,
            (
                request["request_id"],
                shipper["id"],
                start,
                end,
                req.start_location.lat if req.start_location else None,
                req.start_location.lng if req.start_location else None,
                req.start_location.label if req.start_location else None,
                req.end_location.lat if req.end_location else None,
                req.end_location.lng if req.end_location else None,
                req.end_location.label if req.end_location else None,
                json.dumps(route),
                req.weight,
                req.category,
                req.item_description.strip(),
                request["departure_date"],
            ),
        )
        stored_request = _get_request(connection, request["request_id"])
        result = {
            "request": _public_request(stored_request),
            "waiting_offers": [],
        }
        driver_user_ids = _matching_driver_user_ids(connection, stored_request)
    event_hub.publish([shipper["id"], *driver_user_ids])
    return result


@app.post("/api/requests/{request_id}/select-driver")
def select_request_driver(
    request_id: str,
    selection: SelectDriverRequest,
    current_user: dict = Depends(get_current_user),
):
    shipper = _require_account(current_user, "shipper")
    initialize_database()
    with database_connection() as connection:
        connection.execute("BEGIN IMMEDIATE")
        request = _get_request(connection, request_id)
        if not request or request["shipper_user_id"] != shipper["id"]:
            raise HTTPException(status_code=404, detail="Transport request not found.")
        trip = _get_trip(connection, selection.trip_id)
        if (
            request["status"] in ("accepted", "in_transit")
            and request["trip_id"] == selection.trip_id
            and trip
        ):
            return {
                "request": _public_request(request),
                "trip": _get_trip_capacity(connection, trip),
                "waiting_offers": [],
            }
        if request["status"] != "pending" or request["trip_id"] is not None:
            raise HTTPException(
                status_code=409,
                detail="Only a pending request can be assigned to a driver.",
            )
        if not trip or not _has_driver_offer(
            connection,
            request_id,
            selection.trip_id,
        ):
            raise HTTPException(
                status_code=409,
                detail="That driver has not offered to accept this shipment.",
            )
        if trip["status"] not in ("planned", "active"):
            raise HTTPException(
                status_code=409,
                detail="That driver's trip is no longer accepting shipments.",
            )
        if request["departure_date"] != trip["departure_date"]:
            raise HTTPException(
                status_code=409,
                detail="The driver's trip does not match the shipment date.",
            )

        assigned_requests = _get_trip_requests(connection, selection.trip_id)
        plan = _plan_request_for_trip(
            connection,
            trip,
            assigned_requests,
            request,
        )
        if not plan or not plan["can_accept"]:
            raise HTTPException(
                status_code=409,
                detail="The driver's trip no longer has a feasible route and capacity for this shipment.",
            )

        recipient_ids = _request_offer_driver_user_ids(connection, request_id)
        recipient_ids.update(_matching_driver_user_ids(connection, request))
        connection.execute(
            """
            UPDATE transport_requests
            SET status = 'accepted', trip_id = ?, updated_at = CURRENT_TIMESTAMP
            WHERE request_id = ?
            """,
            (selection.trip_id, request_id),
        )
        connection.execute(
            """
            UPDATE trips
            SET route_json = ?, stop_order_json = ?, updated_at = CURRENT_TIMESTAMP
            WHERE trip_id = ?
            """,
            (
                json.dumps(plan["route"]),
                json.dumps(plan["stop_order"]),
                selection.trip_id,
            ),
        )
        connection.execute(
            "DELETE FROM request_driver_offers WHERE request_id = ?",
            (request_id,),
        )
        updated_trip = _get_trip(connection, selection.trip_id)
        recipient_ids.update(_trip_subscriber_ids(connection, updated_trip))
        recipient_ids.add(shipper["id"])
        result = {
            "request": _public_request(_get_request(connection, request_id)),
            "trip": _get_trip_capacity(connection, updated_trip),
            "waiting_offers": [],
        }

    event_hub.publish(recipient_ids)
    return result


@app.post("/api/requests/{request_id}/cancel")
def cancel_transport_request(
    request_id: str,
    current_user: dict = Depends(get_current_user),
):
    shipper = _require_account(current_user, "shipper")
    initialize_database()
    with database_connection() as connection:
        connection.execute("BEGIN IMMEDIATE")
        request = _get_request(connection, request_id)
        if not request or request["shipper_user_id"] != shipper["id"]:
            raise HTTPException(status_code=404, detail="Transport request not found.")
        if request["status"] not in ("pending", "accepted"):
            raise HTTPException(
                status_code=409,
                detail="Only pending or accepted requests can be cancelled.",
            )
        recipient_ids = [shipper["id"]]
        recipient_ids.extend(
            _request_offer_driver_user_ids(connection, request_id)
        )
        if request["trip_id"]:
            assigned_trip = _get_trip(connection, request["trip_id"])
            if assigned_trip:
                recipient_ids.append(assigned_trip["driver_user_id"])
        else:
            recipient_ids.extend(_matching_driver_user_ids(connection, request))
        connection.execute(
            "DELETE FROM request_driver_offers WHERE request_id = ?",
            (request_id,),
        )
        connection.execute(
            """
            UPDATE transport_requests
            SET status = 'cancelled', trip_id = NULL, updated_at = CURRENT_TIMESTAMP
            WHERE request_id = ?
            """,
            (request_id,),
        )
        result = _public_request(_get_request(connection, request_id))
    event_hub.publish(recipient_ids)
    return result


@app.post("/api/requests/{request_id}/ai-recommendations")
def get_ai_backhaul_recommendations(
    request_id: str,
    current_user: dict = Depends(get_current_user),
):
    shipper = _require_account(current_user, "shipper")
    initialize_database()
    with database_connection() as connection:
        request = _get_request(connection, request_id)
        if not request or request["shipper_user_id"] != shipper["id"]:
            raise HTTPException(status_code=404, detail="Transport request not found.")
        if request["status"] != "pending":
            raise HTTPException(
                status_code=409,
                detail="AI recommendations are available only for pending requests.",
            )

        try:
            models = load_backhaul_models()
        except (FileNotFoundError, ValueError) as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

        departure_date = date.fromisoformat(request["departure_date"])
        lane_distance = route_distance_km(request["route"])
        demand_features = build_demand_features(
            lane_distance_km=lane_distance,
            departure_date=departure_date,
            category=request["category"],
            origin=request["start"],
            destination=request["end"],
            node_coordinates=ROAD_NODE_COORDINATES,
        )
        forecast_weekly_loads = predict_weekly_demand(models, demand_features)
        recommendations = []
        offered_trip_ids = {
            offer["trip_id"]
            for offer in _waiting_driver_offers(connection, request)
        }

        for match in _matching_trips(connection, request):
            if not match["can_accept"] or match["trip_id"] not in offered_trip_ids:
                continue

            trip = _get_trip(connection, match["trip_id"])
            if not trip:
                continue
            assigned_requests = _get_trip_requests(connection, trip["trip_id"])
            route_start = _route_start_node(connection, trip)
            base_plan = plan_trip_route(
                route_start,
                trip["end"],
                trip.get("stop_order", []),
                assigned_requests,
                blocked_edge=BLOCKED_EDGE,
            )
            candidate_plan = _plan_request_for_trip(
                connection,
                trip,
                assigned_requests,
                request,
            )
            if not base_plan or not candidate_plan or not candidate_plan["can_accept"]:
                continue

            base_route, _ = base_plan
            candidate_route = candidate_plan["route"]
            base_distance = route_distance_km(base_route)
            candidate_distance = route_distance_km(candidate_route)
            detour_km = max(0.0, candidate_distance - base_distance)
            on_exact_route = route_contains_segment(
                base_route,
                request["start"],
                request["end"],
            )
            estimated_wait_hours = DEFAULT_WAIT_HOURS

            match_features = build_match_features(
                route_distance_km=candidate_distance,
                detour_km=detour_km,
                on_exact_route=on_exact_route,
                weight_fit_ratio=(
                    request["weight"] / match["request_capacity"]
                ),
                departure_date=departure_date,
                category=request["category"],
                estimated_wait_hours=estimated_wait_hours,
                forecast_weekly_loads=forecast_weekly_loads,
            )
            eta_features = build_eta_features(
                route_distance_km=candidate_distance,
                stop_count=len(candidate_plan["stop_order"]),
                departure_date=departure_date,
                category=request["category"],
                estimated_wait_hours=estimated_wait_hours,
            )
            estimated_cost = estimate_rate_floor(detour_km, estimated_wait_hours)
            recommendations.append({
                "trip_id": trip["trip_id"],
                "driver_id": trip["driver_id"],
                "departure_date": trip["departure_date"],
                "route": candidate_route,
                "stop_order": candidate_plan["stop_order"],
                "available_capacity_kg": match["request_capacity"],
                "route_distance_km": round(candidate_distance, 1),
                "detour_km": round(detour_km, 1),
                "synthetic_match_score_pct": round(
                    predict_match_score(models, match_features) * 100,
                    1,
                ),
                "estimated_trip_hours": round(
                    predict_eta_hours(models, eta_features),
                    1,
                ),
                "forecast_weekly_loads": round(forecast_weekly_loads, 1),
                **estimated_cost,
            })

    recommendations.sort(
        key=lambda item: item["synthetic_match_score_pct"],
        reverse=True,
    )
    return {
        "model_source": "synthetic_demo",
        "disclaimer": (
            "Experimental recommendations trained on synthetic generated data. "
            "Scores, demand, travel times, and rate floors are not validated "
            "against real carrier outcomes and must not trigger automatic dispatch."
        ),
        "cost_assumptions": COST_ASSUMPTIONS,
        "recommendations": recommendations[:5],
    }


@app.get("/api/trips/{trip_id}/requests")
def get_trip_requests(
    trip_id: str,
    current_user: dict = Depends(get_current_user),
):
    driver = _require_account(current_user, "driver")
    initialize_database()
    with database_connection() as connection:
        trip = _get_trip(connection, trip_id)
        if not trip or trip["driver_user_id"] != driver["id"]:
            raise HTTPException(status_code=404, detail="Trip not found.")
        if trip["status"] == "cancelled":
            return []

        if trip["status"] in ("planned", "active"):
            rows = connection.execute(
                REQUEST_SELECT
                + """
                WHERE (
                    r.status = 'pending' AND r.trip_id IS NULL
                    AND r.departure_date = ?
                )
                   OR r.trip_id = ?
                ORDER BY r.created_at
                """,
                (trip["departure_date"], trip_id),
            ).fetchall()
        else:
            rows = connection.execute(
                REQUEST_SELECT
                + " WHERE r.trip_id = ? ORDER BY r.created_at",
                (trip_id,),
            ).fetchall()
        candidates = [_request_from_row(row) for row in rows]
        assigned_requests = _get_trip_requests(connection, trip_id)
        result = []
        for request in candidates:
            has_offer = (
                request["status"] == "pending"
                and _has_driver_offer(connection, request["request_id"], trip_id)
            )
            plan = (
                _plan_request_for_trip(connection, trip, assigned_requests, request)
                if request["status"] == "pending"
                else None
            )
            if request["status"] == "pending" and not plan and not has_offer:
                continue
            capacity = (
                plan["request_capacity"]
                if plan
                else 0
            )
            result.append({
                **_public_request(request),
                "can_accept": (
                    request["status"] == "pending"
                    and not has_offer
                    and bool(plan and plan["can_accept"])
                ),
                "request_capacity": capacity,
                "offer_status": "waiting" if has_offer else None,
            })
        return result


@app.post("/api/trips/{trip_id}/requests/{request_id}/accept")
def accept_transport_request(
    trip_id: str,
    request_id: str,
    current_user: dict = Depends(get_current_user),
):
    driver = _require_account(current_user, "driver")
    initialize_database()
    with database_connection() as connection:
        connection.execute("BEGIN IMMEDIATE")
        trip = _get_trip(connection, trip_id)
        if not trip or trip["driver_user_id"] != driver["id"]:
            raise HTTPException(status_code=404, detail="Trip not found.")
        if trip["status"] not in ("planned", "active"):
            raise HTTPException(status_code=409, detail="This trip is not accepting requests.")
        request = _get_request(connection, request_id)
        if not request:
            raise HTTPException(status_code=404, detail="Transport request not found.")
        if request["status"] in ("accepted", "in_transit") and request["trip_id"] == trip_id:
            return {
                "request": _public_request(request),
                "trip": _get_trip_capacity(connection, trip),
            }
        if request["status"] != "pending" or request["trip_id"] is not None:
            raise HTTPException(
                status_code=409,
                detail="This request is not available for acceptance.",
            )
        if request["departure_date"] != trip["departure_date"]:
            raise HTTPException(
                status_code=409,
                detail="This request does not match the trip departure date.",
            )

        assigned_requests = _get_trip_requests(connection, trip_id)
        plan = _plan_request_for_trip(connection, trip, assigned_requests, request)
        if not plan:
            raise HTTPException(
                status_code=409,
                detail="No available road route can include this shipment.",
            )
        request_capacity = plan["request_capacity"]
        if request["weight"] > request_capacity:
            raise HTTPException(
                status_code=409,
                detail="Not enough remaining truck capacity for this request.",
            )

        connection.execute(
            """
            INSERT INTO request_driver_offers (request_id, trip_id)
            VALUES (?, ?)
            ON CONFLICT(request_id, trip_id)
            DO NOTHING
            """,
            (request_id, trip_id),
        )
        result = {
            "request": _public_request(request),
            "offer_status": "waiting",
        }
        recipient_ids = {driver["id"], request["shipper_user_id"]}
    event_hub.publish(recipient_ids)
    return result


def _transition_transport_request(
    trip_id: str,
    request_id: str,
    current_user: dict,
    action: Literal["pickup", "deliver"],
) -> dict:
    driver = _require_account(current_user, "driver")
    initialize_database()
    with database_connection() as connection:
        connection.execute("BEGIN IMMEDIATE")
        trip = _get_trip(connection, trip_id)
        if not trip or trip["driver_user_id"] != driver["id"]:
            raise HTTPException(status_code=404, detail="Trip not found.")
        if trip["status"] != "active":
            raise HTTPException(
                status_code=409,
                detail="Shipment progress can only be updated on an active trip.",
            )
        request = _get_request(connection, request_id)
        if not request or request["trip_id"] != trip_id:
            raise HTTPException(
                status_code=404,
                detail="Shipment is not assigned to this trip.",
            )

        expected_status = "accepted" if action == "pickup" else "in_transit"
        if request["status"] != expected_status:
            milestone = "picked up" if action == "pickup" else "in transit"
            raise HTTPException(
                status_code=409,
                detail=f"Shipment must be {milestone} before it can be marked {action}.",
            )

        if action == "pickup":
            connection.execute(
                """
                UPDATE transport_requests
                SET status = 'in_transit', picked_up_at = CURRENT_TIMESTAMP,
                    updated_at = CURRENT_TIMESTAMP
                WHERE request_id = ?
                """,
                (request_id,),
            )
        else:
            connection.execute(
                """
                UPDATE transport_requests
                SET status = 'delivered', delivered_at = CURRENT_TIMESTAMP,
                    updated_at = CURRENT_TIMESTAMP
                WHERE request_id = ?
                """,
                (request_id,),
            )
        result = _public_request(_get_request(connection, request_id))
        recipients = _trip_subscriber_ids(connection, trip)
    event_hub.publish(recipients)
    return result


@app.post("/api/trips/{trip_id}/requests/{request_id}/pickup")
def pickup_transport_request(
    trip_id: str,
    request_id: str,
    current_user: dict = Depends(get_current_user),
):
    return _transition_transport_request(
        trip_id, request_id, current_user, "pickup"
    )


@app.post("/api/trips/{trip_id}/requests/{request_id}/deliver")
def deliver_transport_request(
    trip_id: str,
    request_id: str,
    current_user: dict = Depends(get_current_user),
):
    return _transition_transport_request(
        trip_id, request_id, current_user, "deliver"
    )


def _transition_trip(
    trip_id: str,
    current_user: dict,
    action: Literal["start", "complete", "cancel"],
) -> dict:
    driver = _require_account(current_user, "driver")
    initialize_database()
    with database_connection() as connection:
        connection.execute("BEGIN IMMEDIATE")
        trip = _get_trip(connection, trip_id)
        if not trip or trip["driver_user_id"] != driver["id"]:
            raise HTTPException(status_code=404, detail="Trip not found.")
        assigned_requests = _get_trip_requests(connection, trip_id)

        allowed_status = {
            "start": "planned",
            "complete": "active",
            "cancel": "planned",
        }[action]
        if trip["status"] != allowed_status:
            raise HTTPException(
                status_code=409,
                detail=f"Cannot {action} a trip with status '{trip['status']}'.",
            )
        if action == "complete":
            remaining_deliveries = connection.execute(
                """
                SELECT COUNT(*) FROM transport_requests
                WHERE trip_id = ? AND status != 'delivered'
                """,
                (trip_id,),
            ).fetchone()[0]
            if remaining_deliveries:
                raise HTTPException(
                    status_code=409,
                    detail=(
                        f"Complete each assigned shipment before completing this trip; "
                        f"{remaining_deliveries} remain."
                    ),
                )
        new_status = {
            "start": "active",
            "complete": "completed",
            "cancel": "cancelled",
        }[action]
        connection.execute(
            """
            UPDATE trips
            SET status = ?, updated_at = CURRENT_TIMESTAMP
            WHERE trip_id = ?
            """,
            (new_status, trip_id),
        )
        if action in ("complete", "cancel"):
            connection.execute(
                "DELETE FROM trip_live_locations WHERE trip_id = ?",
                (trip_id,),
            )
        released_offer_rows = []
        released_offer_driver_ids = set()
        if action in ("complete", "cancel"):
            released_offer_rows = connection.execute(
                """
                SELECT DISTINCT request.request_id, request.shipper_user_id
                FROM request_driver_offers AS offer
                JOIN transport_requests AS request
                    ON request.request_id = offer.request_id
                WHERE offer.trip_id = ?
                """,
                (trip_id,),
            ).fetchall()
            released_offer_driver_ids = _request_offer_driver_user_ids_for_trip(
                connection,
                trip_id,
            )
            connection.execute(
                "DELETE FROM request_driver_offers WHERE trip_id = ?",
                (trip_id,),
            )
        if action == "cancel":
            connection.execute(
                """
                UPDATE transport_requests
                SET status = 'pending', trip_id = NULL, updated_at = CURRENT_TIMESTAMP
                WHERE trip_id = ? AND status = 'accepted'
                """,
                (trip_id,),
            )
        updated_trip = _get_trip(connection, trip_id)
        result = _get_trip_capacity(connection, updated_trip)
        recipient_ids = _trip_subscriber_ids(connection, updated_trip)
        recipient_ids.add(driver["id"])
        recipient_ids.update(
            request["shipper_user_id"] for request in assigned_requests
        )
        recipient_ids.update(released_offer_driver_ids)
        recipient_ids.update(row["shipper_user_id"] for row in released_offer_rows)
        if action in ("complete", "cancel"):
            released_request_ids = {row["request_id"] for row in released_offer_rows}
            if action == "cancel":
                released_request_ids.update(
                    request["request_id"]
                    for request in assigned_requests
                    if request["status"] == "accepted"
                )
            for released_request_id in released_request_ids:
                request = _get_request(connection, released_request_id)
                if request:
                    recipient_ids.add(request["shipper_user_id"])
                    if request["status"] == "pending":
                        recipient_ids.update(
                            _matching_driver_user_ids(connection, request)
                        )
    event_hub.publish(recipient_ids)
    return result


@app.post("/api/trips/{trip_id}/start")
def start_trip(trip_id: str, current_user: dict = Depends(get_current_user)):
    return _transition_trip(trip_id, current_user, "start")


@app.post("/api/trips/{trip_id}/complete")
def complete_trip(trip_id: str, current_user: dict = Depends(get_current_user)):
    return _transition_trip(trip_id, current_user, "complete")


@app.post("/api/trips/{trip_id}/cancel")
def cancel_trip(trip_id: str, current_user: dict = Depends(get_current_user)):
    return _transition_trip(trip_id, current_user, "cancel")


@app.post("/api/match")
def match_shipper(
    req: ShipperMatchRequest,
    current_user: dict = Depends(get_current_user),
):
    shipper = _require_account(current_user, "shipper")
    if req.start == req.end:
        raise HTTPException(
            status_code=400,
            detail="Start location and destination cannot be the same.",
        )

    initialize_database()
    drivers = []
    with database_connection() as connection:
        rows = connection.execute(
            TRIP_SELECT
            + """
            WHERE t.departure_date >= ?
              AND t.status = 'planned'
            """,
            (date.today().isoformat(),),
        ).fetchall()
        for row in rows:
            trip = _trip_from_row(row)
            trip_capacity = _get_trip_capacity(connection, trip)
            drivers.append({
                "driver_id": trip["driver_id"],
                "current_weight": trip_capacity["booked_weight"],
                "max_weight": trip["max_weight"],
                "start": trip["start"],
                "end": trip["end"],
            })
    best = find_best_driver(req.dict(), drivers, blocked_edge=BLOCKED_EDGE)

    recommendation = None
    if best and best.get("driver_route"):
        # Direct match found on driver's route
        if req.start in best["driver_route"]:
            start_idx = best["driver_route"].index(req.start)
            recommendation = {
                "hub": req.start,
                "distance_from_shipper_km": 0.0,
                "on_exact_corridor": True,
                "feeder_route": [],
                "backhaul_route": best["driver_route"][start_idx:],
            }
        else:
            # Best driver found, but requires a short feeder trip to their nearest hub
            best_hub, best_dist, best_path = None, float("inf"), []
            for node in best["driver_route"]:
                d, p = shortest_path(req.start, node, blocked_edge=BLOCKED_EDGE)
                if p and d < best_dist:
                    best_dist, best_hub, best_path = d, node, p
            if best_hub:
                hub_idx = best["driver_route"].index(best_hub)
                recommendation = {
                    "hub": best_hub,
                    "distance_from_shipper_km": round(best_dist, 1),
                    "on_exact_corridor": False,
                    "feeder_route": best_path,
                    "backhaul_route": best["driver_route"][hub_idx:],
                }
    else:
        # No direct match -> run 2-leg syndicate / hub fallback
        syndicate = find_syndicate_match(req, drivers, blocked_edge=BLOCKED_EDGE)
        if syndicate:
            best = syndicate["match"]
            recommendation = syndicate["recommended_drop_off"]

    return {
        "shipper": {**req.dict(), "shipper_id": shipper["shipper_id"]},
        "blocked_edge": list(BLOCKED_EDGE) if BLOCKED_EDGE else None,
        "best_match": best,
        "recommended_drop_off": recommendation,
    }


@app.post("/api/disruption")
def set_disruption(req: DisruptionRequest):
    global BLOCKED_EDGE
    if req.node_a and req.node_b:
        BLOCKED_EDGE = (req.node_a, req.node_b)
    else:
        BLOCKED_EDGE = None  # Clear roadblock
    return {
        "blocked_edge": list(BLOCKED_EDGE) if BLOCKED_EDGE else None,
        "message": f"Roadblock updated: {BLOCKED_EDGE}",
    }


@app.post("/api/auth/login")
def login(req: LoginRequest):
    user = authenticate_user(req.email, req.password)
    if not user:
        raise HTTPException(status_code=401, detail="Invalid email or password")

    token = create_access_token(user)
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": {
            "email": user["email"],
            "role": user["role"],
            "name": user["name"],
            "driver_id": user.get("driver_id"),
            "shipper_id": user.get("shipper_id"),
        },
    }


@app.post("/api/auth/register", status_code=201)
def register(req: RegistrationRequest):
    email = req.email.lower().strip()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise HTTPException(status_code=422, detail="Enter a valid email address.")
    if req.password != req.password_confirmation:
        raise HTTPException(status_code=400, detail="Passwords do not match.")
    if req.role == "driver" and not all(
        (req.vehicle_id, req.load_limit, req.license_number)
    ):
        raise HTTPException(
            status_code=422,
            detail="Drivers must provide a vehicle ID, load limit, and license number.",
        )
    try:
        return register_user(
            email=email,
            role=req.role,
            name=req.name,
            phone=req.phone,
            vehicle_id=req.vehicle_id,
            load_limit=req.load_limit,
            license_number=req.license_number,
            pan_number=req.pan_number,
            password=req.password,
        )
    except sqlite3.IntegrityError:
        raise HTTPException(
            status_code=409, detail="An account with this email already exists."
        )


@app.get("/api/auth/me")
def get_me(current_user: dict = Depends(get_current_user)):
    return current_user