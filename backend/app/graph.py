import heapq
from math import asin, cos, radians, sin, sqrt

# Bidirectional road graph: town -> {neighbor: OSRM driving distance in km}
ROAD_GRAPH = {
    # East-West Highway: eastern trade corridor
    "Kakarbhitta": {"Birtamod": 16.8},
    "Birtamod": {"Kakarbhitta": 16.8, "Damak": 33.0},
    "Damak": {"Birtamod": 33.0, "Itahari": 43.3},
    "Itahari": {"Damak": 43.3, "Lahan": 105.8, "Biratnagar": 25.0},
    "Biratnagar": {"Itahari": 25.0},
    "Lahan": {"Itahari": 105.8, "Mirchaiya": 33.7},
    "Mirchaiya": {"Lahan": 33.7, "Bardibas": 42.9},
    "Bardibas": {
        "Mirchaiya": 42.9,
        "Janakpur": 35.2,
        "Nijgadh": 83.4,
        "Sindhuli": 71.0,
    },
    "Janakpur": {"Bardibas": 35.2},
    "Nijgadh": {"Bardibas": 83.4, "Pathlaiya": 21.3},
    "Pathlaiya": {"Nijgadh": 21.3, "Hetauda": 33.4, "Birgunj": 21.6},
    "Birgunj": {"Pathlaiya": 21.6},

    # East-West Highway: western trade corridor
    "Butwal": {"Narayangadh": 118.6, "Lamahi": 146.6, "Bhairahawa": 24.7},
    "Bhairahawa": {"Butwal": 24.7},
    "Lamahi": {"Butwal": 146.6, "Kohalpur": 105.7, "Ghorahi": 45.9},
    "Ghorahi": {"Lamahi": 45.9},
    "Kohalpur": {
        "Lamahi": 105.7,
        "Nepalgunj": 21.2,
        "Surkhet": 86.7,
        "Dhangadhi": 170.9,
    },
    "Nepalgunj": {"Kohalpur": 21.2},
    "Surkhet": {"Kohalpur": 86.7},
    "Dhangadhi": {"Kohalpur": 170.9, "Mahendranagar": 59.6},
    "Mahendranagar": {"Dhangadhi": 59.6},

    # Prithvi Highway and Pokhara connection
    "Narayangadh": {"Mugling": 36.0, "Hetauda": 77.5, "Butwal": 118.6},
    "Mugling": {"Narayangadh": 36.0, "Malekhu": 38.4, "Pokhara": 90.3},
    "Pokhara": {"Mugling": 90.3},
    "Malekhu": {"Mugling": 38.4, "Dhading": 26.2},
    "Dhading": {"Malekhu": 26.2, "Naubise": 69.7},
    "Naubise": {"Dhading": 69.7, "Palung": 41.4, "Kalimati": 25.9},

    # Tribhuvan Highway (Hetauda -> Kalimati)
    "Hetauda": {"Narayangadh": 77.5, "Palung": 62.6, "Pathlaiya": 33.4},
    "Palung": {"Hetauda": 62.6, "Daman": 7.4, "Naubise": 41.4},
    "Daman": {"Palung": 7.4},

    # BP Highway
    "Sindhuli": {"Khurkot": 35.5, "Bardibas": 71.0},
    "Khurkot": {"Sindhuli": 35.5, "Nepalthok": 20.0},
    "Nepalthok": {"Khurkot": 20.0, "Dhulikhel": 114.0},
    "Dhulikhel": {"Nepalthok": 114.0, "Banepa": 2.9},

    # Araniko Highway
    "Panchkhal": {"Banepa": 18.3},
    "Banepa": {"Dhulikhel": 2.9, "Panchkhal": 18.3, "Bhaktapur": 11.9},
    "Bhaktapur": {"Banepa": 11.9, "Kalimati": 18.0},

    # Central Hub
    "Kalimati": {"Naubise": 25.9, "Bhaktapur": 18.0},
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
    return 6371 * 2 * asin(sqrt(min(1, haversine)))


def nearest_road_node(latitude: float, longitude: float) -> str:
    return min(
        ROAD_NODE_COORDINATES,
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