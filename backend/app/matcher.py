from app.graph import shortest_path


def evaluate_match(driver: dict, producer: dict, max_detour_km: float = 35.0, blocked_edge=None):
    remaining_cap = driver["max_weight"] - driver["current_weight"]
    if remaining_cap < producer["weight"]:
        return None  # Hard filter: not enough space

    # 1. Driver's normal route
    base_dist, driver_path = shortest_path(driver["start"], driver["end"], blocked_edge=blocked_edge)
    if base_dist == float("inf"):
        return None

    # 2. Check exact corridor match (0 km detour)
    is_on_route = (
        producer["start"] in driver_path
        and producer["end"] in driver_path
        and driver_path.index(producer["start"]) < driver_path.index(producer["end"])
    )

    if is_on_route:
        detour_km = 0.0
    else:
        # 3. Calculate real detour via graph
        leg1, _ = shortest_path(driver["start"], producer["start"], blocked_edge=blocked_edge)
        leg2, _ = shortest_path(producer["start"], producer["end"], blocked_edge=blocked_edge)
        leg3, _ = shortest_path(producer["end"], driver["end"], blocked_edge=blocked_edge)
        detour_km = (leg1 + leg2 + leg3) - base_dist

        if detour_km == float("inf") or detour_km > max_detour_km:
            return None  # Detour too far

    # 4. Compute score (swap this line for model.predict_proba() when using matcher_model.pkl)
    weight_fit_ratio = producer["weight"] / remaining_cap
    is_perishable = 1 if producer["type"].lower() in ["tomato", "cauliflower", "leafy greens"] else 0

    score = (
        (1.0 - (detour_km / max_detour_km)) * 0.55
        + weight_fit_ratio * 0.35
        + is_perishable * 0.10
    )

    return {
        "driver_id": driver["driver_id"],
        "driver_route": driver_path,
        "on_exact_route": is_on_route,
        "detour_km": round(detour_km, 1),
        "weight_fit_pct": round(weight_fit_ratio * 100, 1),
        "match_score": round(score, 3),
    }


def find_best_driver(producer: dict, drivers: list, blocked_edge=None):
    matches = []
    for d in drivers:
        result = evaluate_match(d, producer, blocked_edge=blocked_edge)
        if result:
            matches.append(result)

    matches.sort(key=lambda x: x["match_score"], reverse=True)
    return matches[0] if matches else None