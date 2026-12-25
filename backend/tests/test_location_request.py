import datetime
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

from fastapi import HTTPException

from app import auth
from main import (
    TransportRequestCreate,
    create_transport_request,
    get_transport_requests,
)


class MapLocationRequestTests(unittest.TestCase):
    def setUp(self):
        self.original_database_path = auth.DATABASE_PATH
        self.database_path = Path(tempfile.gettempdir()) / f"farkada-map-{uuid4().hex}.sqlite3"
        auth.DATABASE_PATH = self.database_path
        auth.initialize_database()
        self.shipper_email = "map-shipper@example.com"
        auth.register_user(
            email=self.shipper_email,
            role="shipper",
            name="Map Shipper",
            phone="9800000000",
            vehicle_id=None,
            load_limit=None,
            license_number=None,
            pan_number="PAN-MAP",
            password="map-password-123",
        )

    def tearDown(self):
        auth.DATABASE_PATH = self.original_database_path
        for suffix in ("", "-journal", "-wal", "-shm"):
            path = Path(f"{self.database_path}{suffix}")
            if path.exists():
                path.unlink()

    def test_map_points_persist_and_use_resolved_corridors(self):
        locations = {
            "start_location": {
                "lat": 27.8106,
                "lng": 84.8286,
                "label": "Malekhu warehouse",
            },
            "end_location": {
                "lat": 27.6983,
                "lng": 85.2989,
                "label": "Kalimati depot",
            },
        }
        payload = {
            **locations,
            "pickup_corridor": "Malekhu",
            "dropoff_corridor": "Kalimati",
            "weight": 250,
            "category": "Farming goods",
            "item_description": "Seeds",
            "departure_date": (
                datetime.date.today() + datetime.timedelta(days=1)
            ).isoformat(),
        }
        current_user = {"sub": self.shipper_email}

        automatic = create_transport_request(
            TransportRequestCreate(**payload),
            current_user,
        )["request"]
        self.assertEqual((automatic["start"], automatic["end"]), ("Malekhu", "Kalimati"))
        self.assertEqual(automatic["start_location"], locations["start_location"])
        self.assertEqual(automatic["end_location"], locations["end_location"])

        selected_payload = {**payload, "pickup_corridor": "Mugling"}
        selected = create_transport_request(
            TransportRequestCreate(**selected_payload),
            current_user,
        )["request"]
        self.assertEqual((selected["start"], selected["end"]), ("Mugling", "Kalimati"))

        listed = get_transport_requests(current_user)
        stored_request = next(
            request
            for request in listed
            if request["request_id"] == automatic["request_id"]
        )
        self.assertEqual(stored_request["start_location"], locations["start_location"])

    def test_map_request_requires_explicit_road_resolved_corridors(self):
        payload = {
            "start_location": {
                "lat": 27.8106,
                "lng": 84.8286,
                "label": "Malekhu warehouse",
            },
            "end_location": {
                "lat": 27.6983,
                "lng": 85.2989,
                "label": "Kalimati depot",
            },
            "weight": 250,
            "category": "Farming goods",
            "item_description": "Seeds",
            "departure_date": (
                datetime.date.today() + datetime.timedelta(days=1)
            ).isoformat(),
        }
        with self.assertRaises(HTTPException) as raised:
            create_transport_request(
                TransportRequestCreate(**payload),
                {"sub": self.shipper_email},
            )
        self.assertEqual(
            raised.exception.detail,
            "Select a road-connected corridor hub for pickup and drop-off.",
        )


if __name__ == "__main__":
    unittest.main()
