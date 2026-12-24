from datetime import date
import re
import sqlite3
from threading import Lock
from typing import Literal, Optional
from uuid import uuid4
from fastapi import FastAPI, HTTPException, Depends
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from app.auth import (
    authenticate_user,
    create_access_token,
    get_current_user,
    get_registered_drivers,
    register_user,
)
from app.backhaul import get_request_capacity, get_trip_capacity, request_matches_trip
from app.graph import ROAD_GRAPH, shortest_path
from app.matcher import find_best_driver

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
TRIPS: list[dict] = []
TRANSPORT_REQUESTS: list[dict] = []
STATE_LOCK = Lock()


class ShipperMatchRequest(BaseModel):
    shipper_id: str = "SHP-NEW"
    weight: float
    category: Literal[
        "Chemical goods",
        "Heavy metals",
        "Farming goods",
        "Industrial items",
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


class TransportRequestCreate(BaseModel):
    shipper_name: str = Field(default="Shipper", min_length=1, max_length=120)
    start: str
    end: str
    weight: float = Field(gt=0)
    category: Literal[
        "Chemical goods",
        "Heavy metals",
        "Farming goods",
        "Industrial items",
    ]
    item_description: str = Field(min_length=1, max_length=120)
    departure_date: date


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


@app.get("/api/corridor")
def get_corridor():
    return {
        "nodes": list(ROAD_GRAPH.keys()),
        "graph": ROAD_GRAPH,
        "blocked_edge": list(BLOCKED_EDGE) if BLOCKED_EDGE else None,
    }


@app.get("/api/drivers")
def get_drivers():
    return get_registered_drivers()


@app.get("/api/trips")
def get_trips():
    return [get_trip_capacity(trip, TRANSPORT_REQUESTS) for trip in TRIPS]


@app.post("/api/trips")
def create_trip(req: TripCreate):
    if req.departure_date < date.today():
        raise HTTPException(status_code=400, detail="Departure date cannot be in the past.")
    if req.start == req.end:
        raise HTTPException(status_code=400, detail="Start and destination cannot be the same.")

    driver = next(
        (item for item in get_registered_drivers() if item["driver_id"] == req.driver_id),
        None,
    )
    if not driver:
        raise HTTPException(status_code=404, detail="Driver not found.")
    _, route = shortest_path(req.start, req.end, blocked_edge=BLOCKED_EDGE)
    if not route:
        raise HTTPException(status_code=400, detail="No available road route for these stops.")

    trip = {
        "trip_id": f"TRIP-{uuid4().hex[:8].upper()}",
        "driver_id": req.driver_id,
        "start": req.start,
        "end": req.end,
        "route": route,
        "departure_date": req.departure_date.isoformat(),
        "starting_weight": int(driver["current_weight"]),
        "max_weight": int(driver["max_weight"]),
    }
    with STATE_LOCK:
        TRIPS.append(trip)
    return get_trip_capacity(trip, TRANSPORT_REQUESTS)


@app.get("/api/requests")
def get_transport_requests():
    return list(TRANSPORT_REQUESTS)


@app.get("/api/requests/{request_id}")
def get_transport_request(request_id: str):
    request = next(
        (item for item in TRANSPORT_REQUESTS if item["request_id"] == request_id),
        None,
    )
    if not request:
        raise HTTPException(status_code=404, detail="Transport request not found.")

    trip = None
    if request["trip_id"]:
        trip = next(
            (item for item in TRIPS if item["trip_id"] == request["trip_id"]),
            None,
        )
    return {
        "request": request,
        "trip": get_trip_capacity(trip, TRANSPORT_REQUESTS) if trip else None,
    }


@app.post("/api/requests")
def create_transport_request(req: TransportRequestCreate):
    if req.departure_date < date.today():
        raise HTTPException(status_code=400, detail="Departure date cannot be in the past.")
    if req.start == req.end:
        raise HTTPException(status_code=400, detail="Start and destination cannot be the same.")
    if not req.item_description.strip():
        raise HTTPException(status_code=400, detail="Item description cannot be empty.")
    _, route = shortest_path(req.start, req.end, blocked_edge=BLOCKED_EDGE)
    if not route:
        raise HTTPException(status_code=400, detail="No available road route for these stops.")

    request = {
        "request_id": f"REQ-{uuid4().hex[:8].upper()}",
        "shipper_name": req.shipper_name,
        "start": req.start,
        "end": req.end,
        "route": route,
        "weight": req.weight,
        "category": req.category,
        "item_description": req.item_description.strip(),
        "departure_date": req.departure_date.isoformat(),
        "status": "pending",
        "trip_id": None,
    }
    with STATE_LOCK:
        TRANSPORT_REQUESTS.append(request)

    matching_trips = []
    for trip in TRIPS:
        if not request_matches_trip(request, trip):
            continue
        trip_capacity = get_trip_capacity(trip, TRANSPORT_REQUESTS)
        request_capacity = get_request_capacity(trip, request, TRANSPORT_REQUESTS)
        matching_trips.append({
            **trip_capacity,
            "request_capacity": request_capacity,
            "can_accept": request_capacity >= req.weight,
        })
    matching_trips.sort(
        key=lambda trip: (not trip["can_accept"], -trip["request_capacity"])
    )
    return {"request": request, "matching_trips": matching_trips}


@app.get("/api/trips/{trip_id}/requests")
def get_trip_requests(trip_id: str):
    trip = next((item for item in TRIPS if item["trip_id"] == trip_id), None)
    if not trip:
        raise HTTPException(status_code=404, detail="Trip not found.")

    requests = []
    for request in TRANSPORT_REQUESTS:
        if not request_matches_trip(request, trip):
            continue
        if request["status"] == "accepted" and request["trip_id"] != trip_id:
            continue
        requests.append({
            **request,
            "can_accept": (
                request["status"] == "pending"
                and get_request_capacity(trip, request, TRANSPORT_REQUESTS)
                >= request["weight"]
            ),
        })
    return requests


@app.post("/api/trips/{trip_id}/requests/{request_id}/accept")
def accept_transport_request(trip_id: str, request_id: str):
    with STATE_LOCK:
        trip = next((item for item in TRIPS if item["trip_id"] == trip_id), None)
        request = next(
            (item for item in TRANSPORT_REQUESTS if item["request_id"] == request_id),
            None,
        )
        if not trip:
            raise HTTPException(status_code=404, detail="Trip not found.")
        if not request:
            raise HTTPException(status_code=404, detail="Transport request not found.")
        if not request_matches_trip(request, trip):
            raise HTTPException(
                status_code=409,
                detail="This request does not match the trip route and departure date.",
            )
        if request["status"] == "accepted":
            if request["trip_id"] == trip_id:
                return {
                    "request": request,
                    "trip": get_trip_capacity(trip, TRANSPORT_REQUESTS),
                }
            raise HTTPException(
                status_code=409,
                detail="This request has already been accepted for another trip.",
            )

        request_capacity = get_request_capacity(trip, request, TRANSPORT_REQUESTS)
        if request["weight"] > request_capacity:
            raise HTTPException(
                status_code=409,
                detail="Not enough remaining truck capacity for this request.",
            )

        request["status"] = "accepted"
        request["trip_id"] = trip_id
        return {
            "request": request,
            "trip": get_trip_capacity(trip, TRANSPORT_REQUESTS),
        }


@app.post("/api/match")
def match_shipper(req: ShipperMatchRequest):
    if req.start == req.end:
        raise HTTPException(
            status_code=400,
            detail="Start location and destination cannot be the same.",
        )

    registered_drivers = {
        driver["driver_id"]: driver for driver in get_registered_drivers()
    }
    drivers = []
    for trip in TRIPS:
        if trip["departure_date"] < date.today().isoformat():
            continue
        driver = registered_drivers.get(trip["driver_id"])
        if not driver:
            continue
        trip_capacity = get_trip_capacity(trip, TRANSPORT_REQUESTS)
        drivers.append({
            "driver_id": driver["driver_id"],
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
        "shipper": req.dict(),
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