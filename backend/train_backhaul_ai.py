import argparse
import csv
from datetime import date, timedelta
import math
from pathlib import Path
import random

import joblib
from sklearn.ensemble import RandomForestRegressor
from sklearn.metrics import mean_absolute_error
from sklearn.model_selection import train_test_split

from app.backhaul_ai import (
    DEMAND_FEATURE_NAMES,
    ETA_FEATURE_NAMES,
    MATCH_FEATURE_NAMES,
    MODEL_PATH,
    build_demand_features,
    category_code,
)
from app.backhaul import route_contains_segment
from app.graph import ROAD_NODE_COORDINATES, shortest_path


BACKEND_DIR = Path(__file__).resolve().parent
DATASET_PATH = BACKEND_DIR / "data" / "synthetic_backhaul_training.csv"
DATASET_LABELS = (
    "synthetic_match_score",
    "synthetic_eta_hours",
    "synthetic_weekly_loads",
)
CATEGORIES = tuple(
    (
        "Chemical goods",
        "Heavy metals",
        "Farming goods",
        "Industrial items",
    )
)


def _synthetic_weekly_loads(
    lane_distance_km: float,
    departure_date: date,
    category: str,
) -> float:
    month_factor = (
        1.25 if departure_date.month in (9, 10, 11)
        else 0.9 if departure_date.month in (6, 7, 8)
        else 1.0
    )
    weekday_factor = 1.1 if departure_date.weekday() < 5 else 0.8
    category_factor = {
        "Chemical goods": 0.9,
        "Heavy metals": 1.05,
        "Farming goods": 1.2,
        "Industrial items": 1.0,
    }[category]
    return (0.8 + lane_distance_km / 85) * month_factor * weekday_factor * category_factor


def _sample_load_route(
    rng: random.Random,
    nodes: list[str],
    trip_start: str,
    trip_end: str,
    trip_distance: float,
    trip_route: list[str],
) -> tuple[str, str, float, bool]:
    if len(trip_route) > 1 and rng.random() < 0.6:
        start_index, end_index = sorted(
            rng.sample(range(len(trip_route)), 2)
        )
        load_start, load_end = trip_route[start_index], trip_route[end_index]
        return load_start, load_end, 0.0, True

    for _ in range(30):
        load_start, load_end = rng.sample(nodes, 2)
        lane_distance, lane_route = shortest_path(load_start, load_end)
        if not lane_route or not math.isfinite(lane_distance):
            continue
        on_route = route_contains_segment(trip_route, load_start, load_end)
        if on_route:
            return load_start, load_end, 0.0, True

        to_pickup, _ = shortest_path(trip_start, load_start)
        from_dropoff, _ = shortest_path(load_end, trip_end)
        detour = to_pickup + lane_distance + from_dropoff - trip_distance
        if math.isfinite(detour):
            return load_start, load_end, max(0.0, detour), False

    raise RuntimeError("Could not generate a connected synthetic load route.")


def generate_synthetic_dataset(
    row_count: int = 6000,
    seed: int = 42,
) -> list[dict[str, float]]:
    if row_count < 100:
        raise ValueError("Generate at least 100 synthetic examples for training.")

    rng = random.Random(seed)
    nodes = list(ROAD_NODE_COORDINATES)
    first_day = date(2022, 1, 1)
    rows: list[dict[str, float]] = []

    while len(rows) < row_count:
        trip_start, trip_end = rng.sample(nodes, 2)
        trip_distance, trip_route = shortest_path(trip_start, trip_end)
        if not trip_route or not math.isfinite(trip_distance):
            continue

        load_start, load_end, detour_km, on_exact_route = _sample_load_route(
            rng,
            nodes,
            trip_start,
            trip_end,
            trip_distance,
            trip_route,
        )
        lane_distance, _ = shortest_path(load_start, load_end)
        category = rng.choice(CATEGORIES)
        departure_date = first_day + timedelta(days=rng.randrange(365 * 5))
        estimated_wait_hours = rng.uniform(0.0, 4.0)
        weight_fit_ratio = rng.uniform(0.05, 1.0)
        route_distance = trip_distance + detour_km
        stop_count = rng.randint(2, 8)

        demand_features = build_demand_features(
            lane_distance_km=lane_distance,
            departure_date=departure_date,
            category=category,
            origin=load_start,
            destination=load_end,
            node_coordinates=ROAD_NODE_COORDINATES,
        )
        weekly_loads = _synthetic_weekly_loads(
            lane_distance,
            departure_date,
            category,
        ) + rng.gauss(0.0, 0.35)
        weekly_loads = max(0.0, weekly_loads)

        detour_scale = max(35.0, trip_distance * 0.25)
        detour_quality = max(0.0, 1.0 - min(1.0, detour_km / detour_scale))
        demand_quality = min(1.0, weekly_loads / 10.0)
        wait_quality = 1.0 - min(1.0, estimated_wait_hours / 4.0)
        synthetic_match_score = min(
            1.0,
            max(
                0.0,
                0.32 * float(on_exact_route)
                + 0.28 * detour_quality
                + 0.18 * weight_fit_ratio
                + 0.12 * demand_quality
                + 0.10 * wait_quality
                + rng.gauss(0.0, 0.04),
            ),
        )

        seasonal_slowdown = 6.0 if departure_date.month in (6, 7, 8) else 0.0
        typical_speed_kmh = max(
            18.0,
            42.0 - min(12.0, route_distance * 0.012) - seasonal_slowdown,
        )
        eta_hours = (
            route_distance / typical_speed_kmh
            + stop_count * 0.3
            + estimated_wait_hours
            + rng.gauss(0.0, 0.2)
        )

        row = {
            **{
                name: float(value)
                for name, value in demand_features.items()
            },
            "route_distance_km": route_distance,
            "detour_km": detour_km,
            "on_exact_route": float(on_exact_route),
            "weight_fit_ratio": weight_fit_ratio,
            "stop_count": float(stop_count),
            "estimated_wait_hours": estimated_wait_hours,
            "forecast_weekly_loads": weekly_loads,
            "synthetic_match_score": synthetic_match_score,
            "synthetic_eta_hours": max(0.0, eta_hours),
            "synthetic_weekly_loads": weekly_loads,
        }
        rows.append(row)

    return rows


def _train_model(
    rows: list[dict[str, float]],
    feature_names: tuple[str, ...],
    target_name: str,
) -> tuple[RandomForestRegressor, float]:
    features = [[row[name] for name in feature_names] for row in rows]
    targets = [row[target_name] for row in rows]
    x_train, x_test, y_train, y_test = train_test_split(
        features,
        targets,
        test_size=0.2,
        random_state=42,
    )
    model = RandomForestRegressor(
        n_estimators=50,
        max_depth=10,
        max_leaf_nodes=64,
        min_samples_leaf=8,
        random_state=42,
        n_jobs=1,
    )
    model.fit(x_train, y_train)
    return model, mean_absolute_error(y_test, model.predict(x_test))


def train_models(rows: list[dict[str, float]]) -> dict[str, object]:
    match_model, match_mae = _train_model(
        rows, MATCH_FEATURE_NAMES, "synthetic_match_score"
    )
    eta_model, eta_mae = _train_model(
        rows, ETA_FEATURE_NAMES, "synthetic_eta_hours"
    )
    demand_model, demand_mae = _train_model(
        rows, DEMAND_FEATURE_NAMES, "synthetic_weekly_loads"
    )
    bundle: dict[str, object] = {
        "schema_version": 1,
        "training_data": "synthetic",
        "match_model": match_model,
        "eta_model": eta_model,
        "demand_model": demand_model,
    }
    print(
        "Synthetic holdout MAE only (not real-world accuracy): "
        f"match score={match_mae:.3f}, "
        f"ETA hours={eta_mae:.2f}, weekly loads={demand_mae:.2f}"
    )
    return bundle


def write_dataset(rows: list[dict[str, float]]) -> None:
    DATASET_PATH.parent.mkdir(parents=True, exist_ok=True)
    fieldnames = sorted(rows[0])
    with DATASET_PATH.open("w", newline="", encoding="utf-8") as dataset_file:
        writer = csv.DictWriter(dataset_file, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Generate synthetic Nepal backhaul data and train demo models."
    )
    parser.add_argument("--rows", type=int, default=6000)
    args = parser.parse_args()

    rows = generate_synthetic_dataset(row_count=args.rows)
    write_dataset(rows)
    bundle = train_models(rows)
    joblib.dump(bundle, MODEL_PATH)
    print(f"Wrote {len(rows)} synthetic examples to {DATASET_PATH}")
    print(f"Saved the synthetic demo model to {MODEL_PATH}")


if __name__ == "__main__":
    main()
