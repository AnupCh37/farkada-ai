import datetime
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient

from app import auth
from main import app


class DriverOfferTests(unittest.TestCase):
    def setUp(self):
        self.original_database_path = auth.DATABASE_PATH
        self.database_path = Path(tempfile.gettempdir()) / f"farkada-{uuid4().hex}.sqlite3"
        auth.DATABASE_PATH = self.database_path
        self.client = TestClient(app)
        self.departure_date = (
            datetime.date.today() + datetime.timedelta(days=1)
        ).isoformat()
        self.driver_one_headers, self.driver_one_id = self._register(
            "offer-driver-one@example.com",
            "driver",
        )
        self.driver_two_headers, self.driver_two_id = self._register(
            "offer-driver-two@example.com",
            "driver",
        )
        self.shipper_headers, _ = self._register(
            "offer-shipper@example.com",
            "shipper",
        )
        self.other_shipper_headers, _ = self._register(
            "other-offer-shipper@example.com",
            "shipper",
        )

    def tearDown(self):
        self.client.close()
        auth.DATABASE_PATH = self.original_database_path
        for suffix in ("", "-journal", "-wal", "-shm"):
            path = Path(f"{self.database_path}{suffix}")
            if path.exists():
                path.unlink()

    def _register(self, email, role, load_limit=4000):
        registration = {
            "email": email,
            "password": "driver-offer-password",
            "password_confirmation": "driver-offer-password",
            "role": role,
            "name": email.split("@")[0],
            "phone": "9800000000",
            "pan_number": "PAN-123",
        }
        if role == "driver":
            registration.update({
                "vehicle_id": f"VEH-{email.split('@')[0]}",
                "load_limit": load_limit,
                "license_number": f"LICENSE-{email.split('@')[0]}",
            })
        created = self.client.post("/api/auth/register", json=registration)
        self.assertEqual(created.status_code, 201, created.text)
        login = self.client.post(
            "/api/auth/login",
            json={"email": email, "password": registration["password"]},
        )
        self.assertEqual(login.status_code, 200, login.text)
        return (
            {"Authorization": f"Bearer {login.json()['access_token']}"},
            created.json().get("driver_id") or created.json()["shipper_id"],
        )

    def _create_trip(self, headers, driver_id, start="Malekhu", end="Kalimati"):
        response = self.client.post(
            "/api/trips",
            headers=headers,
            json={
                "driver_id": driver_id,
                "start": start,
                "end": end,
                "departure_date": self.departure_date,
            },
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def _create_request(self, headers=None, weight=300):
        response = self.client.post(
            "/api/requests",
            headers=headers or self.shipper_headers,
            json={
                "start": "Malekhu",
                "end": "Kalimati",
                "weight": weight,
                "category": "Farming goods",
                "item_description": "Shipment for driver offer test",
                "departure_date": self.departure_date,
            },
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["request"]

    def _offer(self, trip, headers, request):
        response = self.client.post(
            f"/api/trips/{trip['trip_id']}/requests/{request['request_id']}/accept",
            headers=headers,
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_multiple_drivers_wait_for_shipper_selection_then_only_one_is_assigned(self):
        first_trip = self._create_trip(self.driver_one_headers, self.driver_one_id)
        second_trip = self._create_trip(self.driver_two_headers, self.driver_two_id)
        request = self._create_request()

        self._offer(first_trip, self.driver_one_headers, request)
        first_driver_candidates = self.client.get(
            f"/api/trips/{first_trip['trip_id']}/requests",
            headers=self.driver_one_headers,
        )
        first_driver_request = next(
            candidate
            for candidate in first_driver_candidates.json()
            if candidate["request_id"] == request["request_id"]
        )
        self.assertEqual(first_driver_request["offer_status"], "waiting")
        self.assertFalse(first_driver_request["can_accept"])
        request_after_first_offer = self.client.get(
            f"/api/requests/{request['request_id']}",
            headers=self.shipper_headers,
        ).json()
        self.assertEqual(request_after_first_offer["request"]["status"], "pending")
        self.assertIsNone(request_after_first_offer["request"]["trip_id"])
        self.assertEqual(
            [offer["driver_id"] for offer in request_after_first_offer["waiting_offers"]],
            [self.driver_one_id],
        )

        second_driver_candidates = self.client.get(
            f"/api/trips/{second_trip['trip_id']}/requests",
            headers=self.driver_two_headers,
        )
        self.assertIn(
            request["request_id"],
            [candidate["request_id"] for candidate in second_driver_candidates.json()],
        )
        self._offer(second_trip, self.driver_two_headers, request)

        request_with_both_offers = self.client.get(
            f"/api/requests/{request['request_id']}",
            headers=self.shipper_headers,
        ).json()
        self.assertEqual(
            {offer["driver_id"] for offer in request_with_both_offers["waiting_offers"]},
            {self.driver_one_id, self.driver_two_id},
        )

        selected = self.client.post(
            f"/api/requests/{request['request_id']}/select-driver",
            headers=self.shipper_headers,
            json={"trip_id": first_trip["trip_id"]},
        )
        self.assertEqual(selected.status_code, 200, selected.text)
        self.assertEqual(selected.json()["request"]["status"], "accepted")
        self.assertEqual(selected.json()["request"]["trip_id"], first_trip["trip_id"])
        self.assertEqual(
            selected.json()["request"]["assigned_driver_id"],
            self.driver_one_id,
        )
        self.assertEqual(selected.json()["waiting_offers"], [])

        second_trip_requests = self.client.get(
            f"/api/trips/{second_trip['trip_id']}/requests",
            headers=self.driver_two_headers,
        )
        self.assertNotIn(
            request["request_id"],
            [candidate["request_id"] for candidate in second_trip_requests.json()],
        )

    def test_only_a_driver_with_a_waiting_offer_can_be_selected_by_request_owner(self):
        offered_trip = self._create_trip(
            self.driver_one_headers,
            self.driver_one_id,
        )
        non_offered_trip = self._create_trip(
            self.driver_two_headers,
            self.driver_two_id,
        )
        request = self._create_request()
        self._offer(offered_trip, self.driver_one_headers, request)

        not_offered = self.client.post(
            f"/api/requests/{request['request_id']}/select-driver",
            headers=self.shipper_headers,
            json={"trip_id": non_offered_trip["trip_id"]},
        )
        self.assertEqual(not_offered.status_code, 409)

        not_owner = self.client.post(
            f"/api/requests/{request['request_id']}/select-driver",
            headers=self.other_shipper_headers,
            json={"trip_id": offered_trip["trip_id"]},
        )
        self.assertEqual(not_owner.status_code, 404)

    def test_cancelled_trip_removes_its_waiting_offer(self):
        first_trip = self._create_trip(self.driver_one_headers, self.driver_one_id)
        request = self._create_request()
        self._offer(first_trip, self.driver_one_headers, request)

        cancelled = self.client.post(
            f"/api/trips/{first_trip['trip_id']}/cancel",
            headers=self.driver_one_headers,
        )
        self.assertEqual(cancelled.status_code, 200, cancelled.text)
        refreshed = self.client.get(
            f"/api/requests/{request['request_id']}",
            headers=self.shipper_headers,
        )
        self.assertEqual(refreshed.json()["request"]["status"], "pending")
        self.assertEqual(refreshed.json()["waiting_offers"], [])

    def test_capacity_is_rechecked_when_shipper_selects_an_offer(self):
        driver_headers, driver_id = self._register(
            "limited-offer-driver@example.com",
            "driver",
            load_limit=500,
        )
        trip = self._create_trip(driver_headers, driver_id)
        first_request = self._create_request(weight=300)
        second_request = self._create_request(weight=300)
        self._offer(trip, driver_headers, first_request)
        self._offer(trip, driver_headers, second_request)

        first_selected = self.client.post(
            f"/api/requests/{first_request['request_id']}/select-driver",
            headers=self.shipper_headers,
            json={"trip_id": trip["trip_id"]},
        )
        self.assertEqual(first_selected.status_code, 200, first_selected.text)

        second_selected = self.client.post(
            f"/api/requests/{second_request['request_id']}/select-driver",
            headers=self.shipper_headers,
            json={"trip_id": trip["trip_id"]},
        )
        self.assertEqual(second_selected.status_code, 409)
        still_pending = self.client.get(
            f"/api/requests/{second_request['request_id']}",
            headers=self.shipper_headers,
        )
        self.assertEqual(still_pending.json()["request"]["status"], "pending")


if __name__ == "__main__":
    unittest.main()
