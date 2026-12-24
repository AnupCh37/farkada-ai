import heapq

# Bidirectional road graph: town -> {neighbor: distance_km}
ROAD_GRAPH = {
    # East-West Highway: eastern trade corridor
    "Kakarbhitta": {"Birtamod": 17},
    "Birtamod": {"Kakarbhitta": 17, "Damak": 22},
    "Damak": {"Birtamod": 22, "Itahari": 40},
    "Itahari": {"Damak": 40, "Lahan": 77, "Biratnagar": 22},
    "Biratnagar": {"Itahari": 22},
    "Lahan": {"Itahari": 77, "Mirchaiya": 17},
    "Mirchaiya": {"Lahan": 17, "Bardibas": 45},
    "Bardibas": {"Mirchaiya": 45, "Janakpur": 25, "Nijgadh": 84, "Sindhuli": 78},
    "Janakpur": {"Bardibas": 25},
    "Nijgadh": {"Bardibas": 84, "Pathlaiya": 25},
    "Pathlaiya": {"Nijgadh": 25, "Hetauda": 32, "Birgunj": 25},
    "Birgunj": {"Pathlaiya": 25},

    # East-West Highway: western trade corridor
    "Butwal": {"Narayangadh": 115, "Lamahi": 145, "Bhairahawa": 25},
    "Bhairahawa": {"Butwal": 25},
    "Lamahi": {"Butwal": 145, "Kohalpur": 108, "Ghorahi": 25},
    "Ghorahi": {"Lamahi": 25},
    "Kohalpur": {"Lamahi": 108, "Nepalgunj": 15, "Surkhet": 85, "Dhangadhi": 161},
    "Nepalgunj": {"Kohalpur": 15},
    "Surkhet": {"Kohalpur": 85},
    "Dhangadhi": {"Kohalpur": 161, "Mahendranagar": 55},
    "Mahendranagar": {"Dhangadhi": 55},

    # Prithvi Highway and Pokhara connection
    "Narayangadh": {"Mugling": 36, "Hetauda": 78, "Butwal": 115},
    "Mugling": {"Narayangadh": 36, "Malekhu": 35, "Pokhara": 95},
    "Pokhara": {"Mugling": 95},
    "Malekhu": {"Mugling": 35, "Dhading": 26},
    "Dhading": {"Malekhu": 26, "Naubise": 28},
    "Naubise": {"Dhading": 28, "Palung": 40, "Kalimati": 26},

    # Tribhuvan Highway (Hetauda -> Kalimati)
    "Hetauda": {"Narayangadh": 78, "Palung": 55, "Pathlaiya": 32},
    "Palung": {"Hetauda": 55, "Daman": 12, "Naubise": 40},
    "Daman": {"Palung": 12},

    # BP Highway
    "Sindhuli": {"Khurkot": 39, "Bardibas": 78},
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