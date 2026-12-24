from typing import Optional
import pandas as pd
from fastapi import FastAPI, HTTPException, Depends
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from app.auth import authenticate_user, create_access_token, get_current_user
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

# Load sample drivers & producers into memory for the MVP
drivers_df = pd.read_csv("app/sample_drivers.csv")
producers_df = pd.read_csv("app/sample_producers.csv")

# Global state for live roadblock simulation
BLOCKED_EDGE: Optional[tuple] = None


class MatchRequest(BaseModel):
    producer_id: str = "PRD-NEW"
    weight: float
    type: str
    start: str
    end: str


class DisruptionRequest(BaseModel):
    node_a: Optional[str] = None
    node_b: Optional[str] = None


class LoginRequest(BaseModel):
    email: str
    password: str


def find_syndicate_match(
    req: MatchRequest, drivers: list, blocked_edge: Optional[tuple] = None
):
    """
    Fallback when no truck runs directly through farmer's start location.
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
                        "distance_from_farmer_km": round(feeder_dist, 1),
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
    return drivers_df.to_dict(orient="records")


@app.get("/api/producers")
def get_producers():
    return producers_df.to_dict(orient="records")


@app.post("/api/match")
def match_producer(req: MatchRequest):
    if req.start == req.end:
        raise HTTPException(
            status_code=400,
            detail="Start location and destination cannot be the same.",
        )

    drivers = drivers_df.to_dict(orient="records")
    best = find_best_driver(req.dict(), drivers, blocked_edge=BLOCKED_EDGE)

    recommendation = None
    if best and best.get("driver_route"):
        # Direct match found on driver's route
        if req.start in best["driver_route"]:
            start_idx = best["driver_route"].index(req.start)
            recommendation = {
                "hub": req.start,
                "distance_from_farmer_km": 0.0,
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
                    "distance_from_farmer_km": round(best_dist, 1),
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
        "producer": req.dict(),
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


@app.get("/api/auth/me")
def get_me(current_user: dict = Depends(get_current_user)):
    return current_user