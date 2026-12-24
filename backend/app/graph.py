import heapq
from math import asin, cos, radians, sin, sqrt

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

ROAD_NODE_COORDINATES = {
    "Kakarbhitta": (26.6436, 88.1437),
    "Birtamod": (26.6448, 87.9914),
    "Damak": (26.665, 87.6953),
    "Itahari": (26.6637, 87.279),
    "Biratnagar": (26.4525, 87.2718),
    "Lahan": (26.7204, 86.4872),
    "Mirchaiya": (26.8462, 86.2207),
    "Bardibas": (26.9912, 85.8942),
    "Janakpur": (26.7271, 85.9407),
    "Nijgadh": (27.1905, 85.1305),
    "Pathlaiya": (27.1639, 84.985),
    "Birgunj": (27.0104, 84.8774),
    "Butwal": (27.7006, 83.4484),
    "Bhairahawa": (27.505, 83.448),
    "Lamahi": (27.8553, 82.2934),
    "Ghorahi": (28.043, 82.487),
    "Kohalpur": (28.2085, 81.679),
    "Nepalgunj": (28.05, 81.6167),
    "Surkhet": (28.6, 81.6333),
    "Dhangadhi": (28.695, 80.593),
    "Mahendranagar": (28.9639, 80.177),
    "Narayangadh": (27.6966, 84.4264),
    "Mugling": (27.8544, 84.5608),
    "Pokhara": (28.2096, 83.9856),
    "Malekhu": (27.8106, 84.8286),
    "Dhading": (27.8667, 84.9),
    "Naubise": (27.7167, 85.1333),
    "Hetauda": (27.4284, 85.0322),
    "Palung": (27.6186, 85.0844),
    "Daman": (27.6056, 85.0806),
    "Sindhuli": (27.2564, 85.9713),
    "Khurkot": (27.365, 86.017),
    "Nepalthok": (27.416, 86.038),
    "Dhulikhel": (27.6221, 85.5428),
    "Banepa": (27.6324, 85.5214),
    "Panchkhal": (27.645, 85.621),
    "Bhaktapur": (27.671, 85.4298),
    "Kalimati": (27.6983, 85.2989),
}


def _distance_km(
    latitude_a: float,
    longitude_a: float,
    latitude_b: float,
    longitude_b: float,
) -> float:
    latitude_delta = radians(latitude_b - latitude_a)
    longitude_delta = radians(longitude_b - longitude_a)
    haversine = (
        sin(latitude_delta / 2) ** 2
        + cos(radians(latitude_a))
        * cos(radians(latitude_b))
        * sin(longitude_delta / 2) ** 2
    )
    return 6371 * 2 * asin(sqrt(haversine))


def nearest_corridor_node(latitude: float, longitude: float) -> str:
    return min(
        ROAD_GRAPH,
        key=lambda node: _distance_km(
            latitude,
            longitude,
            *ROAD_NODE_COORDINATES[node],
        ),
    )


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