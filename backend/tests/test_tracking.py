import datetime
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient

from app import auth
from main import app


class TripTrackingTests(unittest.TestCase):
    def setUp(self):
        self.original_database_path = auth.DATABASE_PATH
        self.database_path = Path(tempfile.gettempdir()) / f"farkada-{uuid4().hex}.sqlite3"
        auth.DATABASE_PATH = self.database_path
        self.client = TestClient(app)
        self.departure_date = (
            datetime.date.today() + datetime.timedelta(days=1)
        ).isoformat()
        self.driver_headers, self.driver_id = self._register(
            "driver@example.com",
            "driver",
            load_limit=4000,
        )
        self.other_driver_headers, _ = self._register(
            "other-driver@example.com",
            "driver",
            load_limit=4000,
        )
        self.shipper_headers, _ = self._register(
            "shipper@example.com",
            "shipper",
        )
        self.other_shipper_headers, _ = self._register(
            "other-shipper@example.com",
            "shipper",
        )

    def tearDown(self):
        self.client.close()
        auth.DATABASE_PATH = self.original_database_path
        for suffix in ("", "-journal", "-wal", "-shm"):
            path = Path(f"{self.database_path}{suffix}")
            if path.exists():
                path.unlink()

    def _register(self, email, role, load_limit=None):
        registration = {
            "email": email,
            "password": "tracking-password-123",
            "password_confirmation": "tracking-password-123",
            "role": role,
            "name": email.split("@")[0],
            "phone": "9800000000",
            "pan_number": "PAN-123",
        }
        if role == "driver":
            registration.update({
                "vehicle_id": "BA 1 PA 1234",
                "load_limit": load_limit,
                "license_number": "LICENSE-123",
            })
        created = self.client.post("/api/auth/register", json=registration)
        self.assertEqual(created.status_code, 201, created.text)
        login = self.client.post(
            "/api/auth/login",
            json={
                "email": email,
                "password": registration["password"],
            },
        )
        self.assertEqual(login.status_code, 200, login.text)
        return (
            {"Authorization": f"Bearer {login.json()['access_token']}"},
            created.json().get("driver_id") or created.json()["shipper_id"],
        )

    def _create_trip(self):
        response = self.client.post(
            "/api/trips",
            headers=self.driver_headers,
            json={
                "driver_id": self.driver_id,
                "start": "Malekhu",
                "end": "Kalimati",
                "departure_date": self.departure_date,
            },
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def _create_request(
        self,
        headers,
        start,
        end,
        description,
        weight=250,
        start_location=None,
        end_location=None,
    ):
        response = self.client.post(
            "/api/requests",
            headers=headers,
            json={
                "start": start,
                "end": end,
                "weight": weight,
                "category": "Industrial items",
                "item_description": description,
                "departure_date": self.departure_date,
                "start_location": start_location,
                "end_location": end_location,
            },
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["request"]

    def _select_driver(self, request, trip_id, shipper_headers):
        response = self.client.post(
            f"/api/requests/{request['request_id']}/select-driver",
            headers=shipper_headers,
            json={"trip_id": trip_id},
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_driver_location_is_owner_scoped_and_deleted_when_trip_completes(self):
        trip = self._create_trip()
        trip_id = trip["trip_id"]
        inactive_update = self.client.post(
            f"/api/trips/{trip_id}/location",
            headers=self.driver_headers,
            json={"latitude": 27.7, "longitude": 84.4},
        )
        self.assertEqual(inactive_update.status_code, 409)
        started = self.client.post(
            f"/api/trips/{trip_id}/start",
            headers=self.driver_headers,
        )
        self.assertEqual(started.status_code, 200, started.text)

        update = self.client.post(
            f"/api/trips/{trip_id}/location",
            headers=self.driver_headers,
            json={
                "latitude": 27.7,
                "longitude": 84.4,
                "accuracy_meters": 12,
            },
        )
        self.assertEqual(update.status_code, 200, update.text)
        self.assertEqual(update.json()["lat"], 27.7)
        self.assertEqual(
            self.client.get(
                f"/api/trips/{trip_id}/tracking",
                headers=self.other_driver_headers,
            ).status_code,
            404,
        )

        complete = self.client.post(
            f"/api/trips/{trip_id}/complete",
            headers=self.driver_headers,
        )
        self.assertEqual(complete.status_code, 200, complete.text)
        tracking = self.client.get(
            f"/api/trips/{trip_id}/tracking",
            headers=self.driver_headers,
        )
        self.assertEqual(tracking.status_code, 200, tracking.text)
        self.assertIsNone(tracking.json()["current_location"])
        with closing(sqlite3.connect(self.database_path)) as connection:
            location_count = connection.execute(
                "SELECT COUNT(*) FROM trip_live_locations WHERE trip_id = ?",
                (trip_id,),
            ).fetchone()[0]
        self.assertEqual(location_count, 0)

    def test_pending_shipment_tracking_has_no_intermediate_hub_points(self):
        request = self._create_request(
            self.shipper_headers,
            "Malekhu",
            "Kalimati",
            "Pending shipment",
            start_location={
                "lat": 27.812,
                "lng": 84.83,
                "label": "Pickup",
            },
            end_location={
                "lat": 27.699,
                "lng": 85.3,
                "label": "Drop-off",
            },
        )
        self.assertGreater(len(request["route"]), 2)

        tracking = self.client.get(
            f"/api/requests/{request['request_id']}/tracking",
            headers=self.shipper_headers,
        )
        self.assertEqual(tracking.status_code, 200, tracking.text)
        route_points = tracking.json()["route_points"]
        self.assertEqual(
            [point["type"] for point in route_points],
            ["pickup", "start", "end", "dropoff"],
        )

    def test_active_trip_offers_and_shipper_selection_reroute_and_hide_identity(self):
        trip = self._create_trip()
        initial_request = self._create_request(
            self.shipper_headers,
            "Malekhu",
            "Kalimati",
            "Initial load",
            start_location={
                "lat": 27.71001,
                "lng": 84.41001,
                "label": "Private pickup",
            },
            end_location={
                "lat": 27.71002,
                "lng": 84.41002,
                "label": "Private drop-off",
            },
        )
        accepted = self.client.post(
            f"/api/trips/{trip['trip_id']}/requests/{initial_request['request_id']}/accept",
            headers=self.driver_headers,
        )
        self.assertEqual(accepted.status_code, 200, accepted.text)
        self.assertEqual(accepted.json()["request"]["status"], "pending")
        self._select_driver(
            initial_request,
            trip["trip_id"],
            self.shipper_headers,
        )
        started = self.client.post(
            f"/api/trips/{trip['trip_id']}/start",
            headers=self.driver_headers,
        )
        self.assertEqual(started.status_code, 200, started.text)
        location_update = self.client.post(
            f"/api/trips/{trip['trip_id']}/location",
            headers=self.driver_headers,
            json={"latitude": 27.7, "longitude": 84.4},
        )
        self.assertEqual(location_update.status_code, 200, location_update.text)

        new_request = self._create_request(
            self.other_shipper_headers,
            "Butwal",
            "Lamahi",
            "New load",
        )
        offers = self.client.get(
            f"/api/trips/{trip['trip_id']}/requests",
            headers=self.driver_headers,
        )
        self.assertEqual(offers.status_code, 200, offers.text)
        offer = next(
            item for item in offers.json()
            if item["request_id"] == new_request["request_id"]
        )
        self.assertTrue(offer["can_accept"])

        accepted_new_request = self.client.post(
            f"/api/trips/{trip['trip_id']}/requests/{new_request['request_id']}/accept",
            headers=self.driver_headers,
        )
        self.assertEqual(accepted_new_request.status_code, 200, accepted_new_request.text)
        self._select_driver(
            new_request,
            trip["trip_id"],
            self.other_shipper_headers,
        )
        tracking = self.client.get(
            f"/api/trips/{trip['trip_id']}/tracking",
            headers=self.driver_headers,
        )
        stop_order = tracking.json()["trip"]["stop_order"]
        pickup_index = next(
            index for index, stop in enumerate(stop_order)
            if stop["request_id"] == new_request["request_id"]
            and stop["action"] == "pickup"
        )
        dropoff_index = next(
            index for index, stop in enumerate(stop_order)
            if stop["request_id"] == new_request["request_id"]
            and stop["action"] == "dropoff"
        )
        self.assertLess(pickup_index, dropoff_index)
        self.assertIn("Butwal", tracking.json()["trip"]["route"])
        self.assertIn("Lamahi", tracking.json()["trip"]["route"])

        shipper_tracking = self.client.get(
            f"/api/requests/{new_request['request_id']}/tracking",
            headers=self.other_shipper_headers,
        )
        self.assertEqual(shipper_tracking.status_code, 200, shipper_tracking.text)
        shipper_tracking_data = shipper_tracking.json()
        self.assertEqual(
            shipper_tracking_data["current_location"]["lat"],
            27.7,
        )
        self.assertNotIn("stop_order", shipper_tracking_data["trip"])
        visible_ids = {
            point.get("request_id")
            for point in shipper_tracking_data["route_points"]
            if point.get("request_id")
        }
        self.assertEqual(visible_ids, {new_request["request_id"]})
        all_visible_coordinates = {
            (point["lat"], point["lng"])
            for point in shipper_tracking_data["route_points"]
        }
        self.assertNotIn((27.71001, 84.41001), all_visible_coordinates)
        self.assertNotIn((27.71002, 84.41002), all_visible_coordinates)
        self.assertEqual(
            self.client.get(
                f"/api/requests/{new_request['request_id']}/tracking",
                headers=self.shipper_headers,
            ).status_code,
            404,
        )

    def test_active_offer_respects_capacity_of_load_already_onboard(self):
        with closing(sqlite3.connect(self.database_path)) as connection:
            connection.execute(
                "UPDATE users SET load_limit = 500 WHERE email = ?",
                ("driver@example.com",),
            )
            connection.commit()

        trip = self._create_trip()
        onboard = self._create_request(
            self.shipper_headers,
            "Malekhu",
            "Kalimati",
            "Onboard load",
            weight=400,
        )
        accepted = self.client.post(
            f"/api/trips/{trip['trip_id']}/requests/{onboard['request_id']}/accept",
            headers=self.driver_headers,
        )
        self.assertEqual(accepted.status_code, 200, accepted.text)
        self._select_driver(
            onboard,
            trip["trip_id"],
            self.shipper_headers,
        )
        started = self.client.post(
            f"/api/trips/{trip['trip_id']}/start",
            headers=self.driver_headers,
        )
        self.assertEqual(started.status_code, 200, started.text)
        picked_up = self.client.post(
            f"/api/trips/{trip['trip_id']}/requests/{onboard['request_id']}/pickup",
            headers=self.driver_headers,
        )
        self.assertEqual(picked_up.status_code, 200, picked_up.text)

        candidate = self._create_request(
            self.other_shipper_headers,
            "Butwal",
            "Lamahi",
            "Over-capacity load",
            weight=200,
        )
        offers = self.client.get(
            f"/api/trips/{trip['trip_id']}/requests",
            headers=self.driver_headers,
        )
        self.assertEqual(offers.status_code, 200, offers.text)
        offer = next(
            item for item in offers.json()
            if item["request_id"] == candidate["request_id"]
        )
        self.assertFalse(offer["can_accept"])
        rejected = self.client.post(
            f"/api/trips/{trip['trip_id']}/requests/{candidate['request_id']}/accept",
            headers=self.driver_headers,
        )
        self.assertEqual(rejected.status_code, 409)
