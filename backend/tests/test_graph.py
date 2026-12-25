from math import asin, cos, radians, sin, sqrt
import unittest

from app.graph import (
    ROAD_GRAPH,
    ROAD_NODE_COORDINATES,
    shortest_path,
)


def straight_line_distance_km(point_a, point_b):
    latitude_a, longitude_a = map(radians, point_a)
    latitude_b, longitude_b = map(radians, point_b)
    latitude_delta = latitude_b - latitude_a
    longitude_delta = longitude_b - longitude_a
    haversine = (
        sin(latitude_delta / 2) ** 2
        + cos(latitude_a) * cos(latitude_b) * sin(longitude_delta / 2) ** 2
    )
    return 6371 * 2 * asin(sqrt(haversine))


class RoadGraphTests(unittest.TestCase):
    def test_major_hubs_are_connected_from_east_to_west(self):
        eastern_hubs = {"Kakarbhitta", "Biratnagar", "Janakpur", "Birgunj"}
        western_hubs = {
            "Butwal",
            "Bhairahawa",
            "Nepalgunj",
            "Surkhet",
            "Dhangadhi",
            "Mahendranagar",
            "Pokhara",
        }

        self.assertTrue(eastern_hubs.issubset(ROAD_GRAPH))
        self.assertTrue(western_hubs.issubset(ROAD_GRAPH))

        distance, route = shortest_path("Kakarbhitta", "Mahendranagar")
        self.assertNotEqual(distance, float("inf"))
        self.assertEqual(route[0], "Kakarbhitta")
        self.assertEqual(route[-1], "Mahendranagar")

    def test_road_connections_are_bidirectional(self):
        for stop, neighbors in ROAD_GRAPH.items():
            for neighbor, distance in neighbors.items():
                self.assertEqual(ROAD_GRAPH[neighbor][stop], distance)

    def test_every_road_node_has_coordinates_for_map_selection(self):
        self.assertEqual(set(ROAD_GRAPH), set(ROAD_NODE_COORDINATES))

    def test_graph_distances_are_not_shorter_than_straight_line_distances(self):
        for start, neighbors in ROAD_GRAPH.items():
            for end, distance in neighbors.items():
                straight_line = straight_line_distance_km(
                    ROAD_NODE_COORDINATES[start],
                    ROAD_NODE_COORDINATES[end],
                )
                self.assertGreaterEqual(
                    distance,
                    straight_line - 0.1,
                    f"{start} to {end} is shorter than its straight-line distance",
                )
