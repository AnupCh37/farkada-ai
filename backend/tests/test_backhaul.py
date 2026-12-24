import unittest

from app.backhaul import (
    get_request_capacity,
    get_trip_capacity,
    request_matches_trip,
    route_contains_segment,
)


class RouteContainsSegmentTests(unittest.TestCase):
    def test_matches_stops_in_trip_direction(self):
        route = ["Malekhu", "Dhading", "Naubise", "Kalimati"]

        self.assertTrue(route_contains_segment(route, "Dhading", "Kalimati"))

    def test_rejects_reverse_direction(self):
        route = ["Malekhu", "Dhading", "Naubise", "Kalimati"]

        self.assertFalse(route_contains_segment(route, "Kalimati", "Dhading"))

    def test_rejects_missing_stops_and_same_stop(self):
        route = ["Malekhu", "Dhading", "Naubise", "Kalimati"]

        self.assertFalse(route_contains_segment(route, "Mugling", "Kalimati"))
        self.assertFalse(route_contains_segment(route, "Dhading", "Dhading"))

    def test_trip_match_requires_same_date_and_forward_route_segment(self):
        trip = {
            "route": ["Malekhu", "Dhading", "Naubise", "Kalimati"],
            "departure_date": "2026-12-25",
        }
        request = {
            "start": "Dhading",
            "end": "Kalimati",
            "departure_date": "2026-12-25",
        }

        self.assertTrue(request_matches_trip(request, trip))
        self.assertFalse(
            request_matches_trip({**request, "departure_date": "2026-12-26"}, trip)
        )
        self.assertFalse(
            request_matches_trip({**request, "start": "Kalimati", "end": "Dhading"}, trip)
        )

    def test_capacity_is_checked_for_overlapping_route_segments(self):
        trip = {
            "trip_id": "TRIP-1",
            "route": ["Malekhu", "Dhading", "Naubise"],
            "departure_date": "2026-12-25",
            "starting_weight": 500,
            "max_weight": 1000,
        }
        requests = [
            {
                "status": "accepted",
                "trip_id": "TRIP-1",
                "start": "Malekhu",
                "end": "Dhading",
                "departure_date": "2026-12-25",
                "weight": 400,
            },
        ]
        candidate = {
            "trip_id": None,
            "status": "pending",
            "start": "Dhading",
            "end": "Naubise",
            "departure_date": "2026-12-25",
            "weight": 450,
        }
        overlapping_candidate = {
            **candidate,
            "end": "Naubise",
            "start": "Malekhu",
            "weight": 200,
        }

        capacity = get_trip_capacity(trip, requests)

        self.assertEqual(capacity["booked_weight"], 900)
        self.assertEqual(capacity["remaining_capacity"], 100)
        self.assertEqual(get_request_capacity(trip, candidate, requests), 500)
        self.assertEqual(get_request_capacity(trip, overlapping_candidate, requests), 100)
