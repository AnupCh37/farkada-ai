def route_contains_segment(route: list[str], start: str, end: str) -> bool:
    try:
        return route.index(start) < route.index(end)
    except ValueError:
        return False


def request_matches_trip(request: dict, trip: dict) -> bool:
    return (
        request["departure_date"] == trip["departure_date"]
        and route_contains_segment(trip["route"], request["start"], request["end"])
    )


def get_trip_capacity(trip: dict, requests: list[dict]) -> dict:
    onboard_weight = trip["starting_weight"] + sum(
        request["weight"]
        for request in requests
        if request["trip_id"] == trip["trip_id"]
        and request["status"] == "in_transit"
    )
    stop_order = trip.get("stop_order", [])
    if stop_order:
        requests_by_id = {request["request_id"]: request for request in requests}
        current_load = onboard_weight
        booked_weight = current_load
        for stop in stop_order:
            request = requests_by_id.get(stop["request_id"])
            if not request or request["trip_id"] != trip["trip_id"]:
                continue
            if stop["action"] == "pickup" and request["status"] == "accepted":
                current_load += request["weight"]
            elif stop["action"] == "dropoff" and request["status"] in (
                "accepted",
                "in_transit",
            ):
                current_load -= request["weight"]
            booked_weight = max(booked_weight, current_load)
        return {
            **trip,
            "onboard_weight": onboard_weight,
            "booked_weight": booked_weight,
            "remaining_capacity": max(0, trip["max_weight"] - booked_weight),
        }

    route = trip["route"]
    segment_weights = [trip["starting_weight"] for _ in range(max(0, len(route) - 1))]
    for request in requests:
        if request["status"] not in ("accepted", "in_transit", "delivered"):
            continue
        if request["trip_id"] != trip["trip_id"]:
            continue
        if not request_matches_trip(request, trip):
            continue
        start_index = route.index(request["start"])
        end_index = route.index(request["end"])
        for segment_index in range(start_index, end_index):
            segment_weights[segment_index] += request["weight"]

    booked_weight = max(segment_weights, default=trip["starting_weight"])
    return {
        **trip,
        "onboard_weight": onboard_weight,
        "booked_weight": booked_weight,
        "remaining_capacity": max(0, trip["max_weight"] - booked_weight),
    }


def get_request_capacity(trip: dict, candidate: dict, requests: list[dict]) -> float:
    if not request_matches_trip(candidate, trip):
        return 0

    route = trip["route"]
    start_index = route.index(candidate["start"])
    end_index = route.index(candidate["end"])
    remaining_capacity = trip["max_weight"] - trip["starting_weight"]

    for segment_index in range(start_index, end_index):
        segment_weight = trip["starting_weight"]
        for request in requests:
            if request["status"] not in ("accepted", "in_transit", "delivered"):
                continue
            if request["trip_id"] != trip["trip_id"]:
                continue
            if not request_matches_trip(request, trip):
                continue
            request_start = route.index(request["start"])
            request_end = route.index(request["end"])
            if request_start <= segment_index < request_end:
                segment_weight += request["weight"]
        remaining_capacity = min(
            remaining_capacity,
            trip["max_weight"] - segment_weight,
        )

    return max(0, remaining_capacity)
