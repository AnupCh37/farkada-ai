from datetime import date
from functools import lru_cache
import math
from pathlib import Path
from typing import Any, TypedDict

import joblib

from app.graph import ROAD_GRAPH


MODEL_PATH = Path(__file__).with_name("backhaul_ai_model.pkl")
SYNTHETIC_CATEGORY_CODES = {
    "Chemical goods": 0,
    "Heavy metals": 1,
    "Farming goods": 2,
    "Industrial items": 3,
    "Food and beverages": 2,
    "Construction materials": 3,
    "Textiles and garments": 3,
    "Electronics and appliances": 3,
    "Furniture and household goods": 3,
    "Automotive parts": 1,
}

MATCH_FEATURE_NAMES = (
    "route_distance_km",
    "detour_km",
    "on_exact_route",
    "weight_fit_ratio",
    "weekday",
    "month",
    "category_code",
    "estimated_wait_hours",
    "forecast_weekly_loads",
)
ETA_FEATURE_NAMES = (
    "route_distance_km",
    "stop_count",
    "weekday",
    "month",
    "category_code",
    "estimated_wait_hours",
)
DEMAND_FEATURE_NAMES = (
    "lane_distance_km",
    "weekday",
    "month",
    "category_code",
    "origin_latitude",
    "origin_longitude",
    "destination_latitude",
    "destination_longitude",
)

DEFAULT_WAIT_HOURS = 1.5
COST_ASSUMPTIONS = {
    "fuel_price_npr_per_liter": 165.0,
    "fuel_efficiency_km_per_liter": 4.0,
    "maintenance_npr_per_km": 15.0,
    "driver_time_npr_per_hour": 300.0,
    "handling_npr_per_load": 500.0,
    "default_wait_hours": DEFAULT_WAIT_HOURS,
    "rate_margin_pct": 15.0,
}


class BackhaulModelBundle(TypedDict):
    schema_version: int
    training_data: str
    match_model: Any
    eta_model: Any
    demand_model: Any


@lru_cache(maxsize=1)
def load_backhaul_models() -> BackhaulModelBundle:
    try:
        bundle = joblib.load(MODEL_PATH)
    except FileNotFoundError as exc:
        raise FileNotFoundError(
            f"Backhaul AI model is missing at {MODEL_PATH}. "
            "Run `python train_backhaul_ai.py` from the backend directory."
        ) from exc

    required_keys = {
        "schema_version",
        "training_data",
        "match_model",
        "eta_model",
        "demand_model",
    }
    if (
        not isinstance(bundle, dict)
        or not required_keys.issubset(bundle)
        or bundle["schema_version"] != 1
        or bundle["training_data"] != "synthetic"
    ):
        raise ValueError("Backhaul AI model has an unsupported or invalid schema.")
    return bundle


def category_code(category: str) -> int:
    try:
        return SYNTHETIC_CATEGORY_CODES[category]
    except KeyError as exc:
        raise ValueError(f"Unsupported shipment category: {category}") from exc


def route_distance_km(route: list[str]) -> float:
    distance = 0.0
    for origin, destination in zip(route, route[1:]):
        edge_distance = ROAD_GRAPH.get(origin, {}).get(destination)
        if edge_distance is None:
            raise ValueError(
                f"Route contains an unknown road segment: {origin} to {destination}."
            )
        distance += edge_distance
    return distance


def build_demand_features(
    *,
    lane_distance_km: float,
    departure_date: date,
    category: str,
    origin: str,
    destination: str,
    node_coordinates: dict[str, tuple[float, float]],
) -> dict[str, float]:
    origin_latitude, origin_longitude = node_coordinates[origin]
    destination_latitude, destination_longitude = node_coordinates[destination]
    return {
        "lane_distance_km": lane_distance_km,
        "weekday": float(departure_date.weekday()),
        "month": float(departure_date.month),
        "category_code": float(category_code(category)),
        "origin_latitude": origin_latitude,
        "origin_longitude": origin_longitude,
        "destination_latitude": destination_latitude,
        "destination_longitude": destination_longitude,
    }


def build_match_features(
    *,
    route_distance_km: float,
    detour_km: float,
    on_exact_route: bool,
    weight_fit_ratio: float,
    departure_date: date,
    category: str,
    estimated_wait_hours: float,
    forecast_weekly_loads: float,
) -> dict[str, float]:
    return {
        "route_distance_km": route_distance_km,
        "detour_km": detour_km,
        "on_exact_route": float(on_exact_route),
        "weight_fit_ratio": weight_fit_ratio,
        "weekday": float(departure_date.weekday()),
        "month": float(departure_date.month),
        "category_code": float(category_code(category)),
        "estimated_wait_hours": estimated_wait_hours,
        "forecast_weekly_loads": forecast_weekly_loads,
    }


def build_eta_features(
    *,
    route_distance_km: float,
    stop_count: int,
    departure_date: date,
    category: str,
    estimated_wait_hours: float,
) -> dict[str, float]:
    return {
        "route_distance_km": route_distance_km,
        "stop_count": float(stop_count),
        "weekday": float(departure_date.weekday()),
        "month": float(departure_date.month),
        "category_code": float(category_code(category)),
        "estimated_wait_hours": estimated_wait_hours,
    }


def _predict(model: Any, feature_names: tuple[str, ...], features: dict[str, float]) -> float:
    prediction = model.predict([[features[name] for name in feature_names]])
    return float(prediction[0])


def predict_match_score(
    models: BackhaulModelBundle, features: dict[str, float]
) -> float:
    return min(1.0, max(0.0, _predict(
        models["match_model"], MATCH_FEATURE_NAMES, features
    )))


def predict_eta_hours(
    models: BackhaulModelBundle, features: dict[str, float]
) -> float:
    return max(0.0, _predict(models["eta_model"], ETA_FEATURE_NAMES, features))


def predict_weekly_demand(
    models: BackhaulModelBundle, features: dict[str, float]
) -> float:
    return max(0.0, _predict(models["demand_model"], DEMAND_FEATURE_NAMES, features))


def estimate_rate_floor(detour_km: float, wait_hours: float) -> dict[str, float]:
    fuel_cost_per_km = (
        COST_ASSUMPTIONS["fuel_price_npr_per_liter"]
        / COST_ASSUMPTIONS["fuel_efficiency_km_per_liter"]
    )
    operating_cost = (
        COST_ASSUMPTIONS["handling_npr_per_load"]
        + max(0.0, detour_km)
        * (fuel_cost_per_km + COST_ASSUMPTIONS["maintenance_npr_per_km"])
        + max(0.0, wait_hours) * COST_ASSUMPTIONS["driver_time_npr_per_hour"]
    )
    rate_floor = math.ceil(
        operating_cost * (1 + COST_ASSUMPTIONS["rate_margin_pct"] / 100)
    )
    return {
        "estimated_incremental_cost_npr": round(operating_cost, 2),
        "minimum_rate_floor_npr": rate_floor,
    }
