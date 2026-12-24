import unittest

from app.graph import (
    ROAD_GRAPH,
    ROAD_NODE_COORDINATES,
    nearest_corridor_node,
    shortest_path,
)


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
        self.assertEqual(nearest_corridor_node(27.8106, 84.8286), "Malekhu")
        self.assertEqual(nearest_corridor_node(27.6983, 85.2989), "Kalimati")
