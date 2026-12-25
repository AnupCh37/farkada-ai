from functools import lru_cache
from typing import Optional

from app.graph import shortest_path


def _request_operations(request: dict) -> list[dict[str, str]]:
    if request["status"] == "accepted":
        return [
            {"request_id": request["request_id"], "action": "pickup"},
            {"request_id": request["request_id"], "action": "dropoff"},
        ]
    if request["status"] == "in_transit":
        return [{"request_id": request["request_id"], "action": "dropoff"}]
    return []


def plan_trip_route(
    start: str,
    end: str,
    stop_order: list[dict[str, str]],
    requests: list[dict],
    candidate_request: Optional[dict] = None,
    blocked_edge: Optional[tuple[str, str]] = None,
) -> Optional[tuple[list[str], list[dict[str, str]]]]:
    requests_by_id = {request["request_id"]: request for request in requests}
    if candidate_request:
        requests_by_id[candidate_request["request_id"]] = candidate_request

    completed: list[dict[str, str]] = []
    remaining: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for stop in stop_order:
        request = requests_by_id.get(stop["request_id"])
        if not request:
            continue
        key = (stop["request_id"], stop["action"])
        status = request["status"]
        if status == "delivered" or (status == "in_transit" and stop["action"] == "pickup"):
            completed.append(stop)
            seen.add(key)
        elif status == "accepted" and stop["action"] in ("pickup", "dropoff"):
            remaining.append(stop)
            seen.add(key)

    for request in requests:
        for operation in _request_operations(request):
            key = (operation["request_id"], operation["action"])
            if key not in seen:
                remaining.append(operation)
                seen.add(key)

    if candidate_request:
        candidate_operations = [
            {"request_id": candidate_request["request_id"], "action": "pickup"},
            {"request_id": candidate_request["request_id"], "action": "dropoff"},
        ]
    else:
        candidate_operations = []

    @lru_cache(maxsize=None)
    def path_between(origin: str, destination: str) -> tuple[float, tuple[str, ...]]:
        distance, path = shortest_path(
            origin,
            destination,
            blocked_edge=blocked_edge,
        )
        return distance, tuple(path)

    def operation_node(operation: dict[str, str]) -> str:
        request = requests_by_id[operation["request_id"]]
        return request["start"] if operation["action"] == "pickup" else request["end"]

    def sequence_distance(operations: list[dict[str, str]]) -> float:
        nodes = [start, *(operation_node(operation) for operation in operations), end]
        total = 0.0
        for origin, destination in zip(nodes, nodes[1:]):
            distance, _ = path_between(origin, destination)
            if distance == float("inf"):
                return distance
            total += distance
        return total

    if candidate_operations:
        best_order: Optional[list[dict[str, str]]] = None
        best_distance = float("inf")
        for pickup_index in range(len(remaining) + 1):
            for dropoff_index in range(pickup_index + 1, len(remaining) + 2):
                proposed = list(remaining)
                proposed.insert(pickup_index, candidate_operations[0])
                proposed.insert(dropoff_index, candidate_operations[1])
                distance = sequence_distance(proposed)
                if distance < best_distance:
                    best_distance = distance
                    best_order = proposed
        if best_order is None or best_distance == float("inf"):
            return None
        remaining = best_order
    elif sequence_distance(remaining) == float("inf"):
        return None

    route: list[str] = []
    nodes = [start, *(operation_node(operation) for operation in remaining), end]
    for origin, destination in zip(nodes, nodes[1:]):
        _, path = path_between(origin, destination)
        if not path:
            return None
        route.extend(path if not route else path[1:])

    return route, completed + remaining
