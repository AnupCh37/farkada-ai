import heapq

# Bidirectional road graph: town -> {neighbor: distance_km}
ROAD_GRAPH = {
    # Prithvi Highway
    "Narayangadh": {"Mugling": 36, "Hetauda": 78},
    "Mugling": {"Narayangadh": 36, "Malekhu": 35},
    "Malekhu": {"Mugling": 35, "Dhading": 26},
    "Dhading": {"Malekhu": 26, "Naubise": 28},
    "Naubise": {"Dhading": 28, "Palung": 40, "Kalimati": 26},

    # Tribhuvan Highway (Hetauda -> Kalimati)
    "Hetauda": {"Narayangadh": 78, "Palung": 55},
    "Palung": {"Hetauda": 55, "Daman": 12, "Naubise": 40},
    "Daman": {"Palung": 12},

    # BP Highway
    "Sindhuli": {"Khurkot": 39},
    "Khurkot": {"Sindhuli": 39, "Nepalthok": 36},
    "Nepalthok": {"Khurkot": 36, "Dhulikhel": 45},
    "Dhulikhel": {"Nepalthok": 45, "Banepa": 4},

    # Araniko Highway
    "Panchkhal": {"Banepa": 14},
    "Banepa": {"Dhulikhel": 4, "Panchkhal": 14, "Bhaktapur": 14},
    "Bhaktapur": {"Banepa": 14, "Kalimati": 14},

    # Central Hub
    "Kalimati": {"Naubise": 26, "Bhaktapur": 14},
}


def shortest_path(start: str, end: str, graph=ROAD_GRAPH, blocked_edge=None):
    """
    Dijkstra's shortest path.
    Optional blocked_edge=("Malekhu", "Dhading") lets you simulate a roadblock!
    Returns (total_distance_km, [list_of_stops]).
    """
    if start not in graph or end not in graph:
        return float("inf"), []

    pq = [(0, start, [start])]
    visited = set()

    while pq:
        dist, node, path = heapq.heappop(pq)
        if node == end:
            return dist, path
        if node in visited:
            continue
        visited.add(node)

        for neighbor, weight in graph.get(node, {}).items():
            # Skip blocked highway segment (for live roadblock demo!)
            if blocked_edge and {node, neighbor} == set(blocked_edge):
                continue
            if neighbor not in visited:
                heapq.heappush(pq, (dist + weight, neighbor, path + [neighbor]))

    return float("inf"), []