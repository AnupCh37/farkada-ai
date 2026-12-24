import unittest

from app.graph import ROAD_GRAPH, shortest_path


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
