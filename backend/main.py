from typing import Optional
import pandas as pd
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from fastapi import FastAPI, HTTPException, Depends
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
    drivers = drivers_df.to_dict(orient="records")
    best = find_best_driver(req.dict(), drivers, blocked_edge=BLOCKED_EDGE)
    return {
        "producer": req.dict(),
        "blocked_edge": list(BLOCKED_EDGE) if BLOCKED_EDGE else None,
        "best_match": best,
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

class LoginRequest(BaseModel):
    email: str
    password: str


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