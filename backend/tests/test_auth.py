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


class RegisteredAccountTests(unittest.TestCase):
    def setUp(self):
        self.original_database_path = auth.DATABASE_PATH
        self.database_path = Path(tempfile.gettempdir()) / f"farkada-{uuid4().hex}.sqlite3"
        auth.DATABASE_PATH = self.database_path

    def tearDown(self):
        auth.DATABASE_PATH = self.original_database_path
        for suffix in ("", "-journal", "-wal", "-shm"):
            path = Path(f"{self.database_path}{suffix}")
            if path.exists():
                path.unlink()

    def test_registered_driver_uses_five_digit_id_and_hashed_password(self):
        password = "registered-password-123"
        user = auth.register_user(
            email="driver@example.com",
            role="driver",
            name="Registered Driver",
            phone="9800000000",
            vehicle_id="BA 1 PA 1234",
            load_limit=4500,
            license_number="LICENSE-123",
            pan_number="PAN-123",
            password=password,
        )

        self.assertRegex(user["driver_id"], r"^DRV-\d{5}$")
        self.assertEqual(
            auth.authenticate_user("driver@example.com", password)["driver_id"],
            user["driver_id"],
        )
        self.assertIsNone(auth.authenticate_user("driver@example.com", "wrong-password"))

        connection = sqlite3.connect(self.database_path)
        try:
            password_hash = connection.execute(
                "SELECT password_hash FROM users WHERE email = ?",
                ("driver@example.com",),
            ).fetchone()[0]
        finally:
            connection.close()
        self.assertNotEqual(password_hash, password)
        self.assertTrue(auth.verify_password(password, password_hash))
        self.assertEqual(auth.get_registered_drivers()[0]["driver_id"], user["driver_id"])

    def test_unregistered_users_cannot_authenticate(self):
        self.assertIsNone(
            auth.authenticate_user("not-registered@example.com", "any-password")
        )

    def test_registered_shipper_gets_id_and_authentication_returns_it(self):
        user = auth.register_user(
            email="shipper@example.com",
            role="shipper",
            name="Registered Shipper",
            phone="9800000000",
            vehicle_id=None,
            load_limit=None,
            license_number=None,
            pan_number="PAN-456",
            password="registered-password-456",
        )

        self.assertEqual(user["shipper_id"], "SHP-00001")
        authenticated_user = auth.authenticate_user(
            "shipper@example.com", "registered-password-456"
        )
        self.assertEqual(authenticated_user["shipper_id"], user["shipper_id"])

    def test_database_migration_backfills_shipper_ids(self):
        with closing(sqlite3.connect(self.database_path)) as connection:
            with connection:
                connection.execute(
                    """
                    CREATE TABLE users (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        email TEXT NOT NULL COLLATE NOCASE UNIQUE,
                        role TEXT NOT NULL CHECK (role IN ('shipper', 'driver')),
                        name TEXT NOT NULL,
                        phone TEXT NOT NULL,
                        vehicle_id TEXT,
                        load_limit REAL,
                        license_number TEXT,
                        pan_number TEXT NOT NULL,
                        password_hash TEXT NOT NULL,
                        driver_id TEXT UNIQUE
                    )
                    """
                )
                connection.execute(
                    """
                    INSERT INTO users (
                        id, email, role, name, phone, pan_number, password_hash
                    ) VALUES (42, 'existing@example.com', 'shipper', 'Existing', '9800', 'PAN', 'hash')
                    """
                )

        auth.initialize_database()
        authenticated_user = auth.authenticate_user("existing@example.com", "incorrect")
        self.assertIsNone(authenticated_user)
        with closing(sqlite3.connect(self.database_path)) as connection:
            shipper_id = connection.execute(
                "SELECT shipper_id FROM users WHERE id = 42"
            ).fetchone()[0]
        self.assertEqual(shipper_id, "SHP-00042")


class TransportRequestShipperIdTests(unittest.TestCase):
    def setUp(self):
        self.original_database_path = auth.DATABASE_PATH
        self.database_path = Path(tempfile.gettempdir()) / f"farkada-{uuid4().hex}.sqlite3"
        auth.DATABASE_PATH = self.database_path
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()
        auth.DATABASE_PATH = self.original_database_path
        for suffix in ("", "-journal", "-wal", "-shm"):
            path = Path(f"{self.database_path}{suffix}")
            if path.exists():
                path.unlink()

    def test_driver_request_lists_include_authenticated_shipper_id(self):
        driver_registration = self.client.post(
            "/api/auth/register",
            json={
                "email": "driver@example.com",
                "password": "driver-password-123",
                "password_confirmation": "driver-password-123",
                "role": "driver",
                "name": "Registered Driver",
                "phone": "9800000000",
                "vehicle_id": "BA 1 PA 1234",
                "load_limit": 4000,
                "license_number": "LICENSE-123",
                "pan_number": "PAN-123",
            },
        )
        self.assertEqual(driver_registration.status_code, 201)
        driver_id = driver_registration.json()["driver_id"]
        driver_login = self.client.post(
            "/api/auth/login",
            json={
                "email": "driver@example.com",
                "password": "driver-password-123",
            },
        )
        driver_headers = {
            "Authorization": f"Bearer {driver_login.json()['access_token']}"
        }

        shipper_registration = self.client.post(
            "/api/auth/register",
            json={
                "email": "shipper@example.com",
                "password": "shipper-password-123",
                "password_confirmation": "shipper-password-123",
                "role": "shipper",
                "name": "Registered Shipper",
                "phone": "9811111111",
                "pan_number": "PAN-456",
            },
        )
        self.assertEqual(shipper_registration.status_code, 201)
        shipper_id = shipper_registration.json()["shipper_id"]
        login = self.client.post(
            "/api/auth/login",
            json={
                "email": "shipper@example.com",
                "password": "shipper-password-123",
            },
        )
        shipper_token = login.json()["access_token"]
        shipper_headers = {"Authorization": f"Bearer {shipper_token}"}

        tomorrow = (datetime.date.today() + datetime.timedelta(days=1)).isoformat()
        trip = self.client.post(
            "/api/trips",
            headers=driver_headers,
            json={
                "driver_id": driver_id,
                "start": "Malekhu",
                "end": "Kalimati",
                "departure_date": tomorrow,
            },
        )
        self.assertEqual(trip.status_code, 200)
        trip_id = trip.json()["trip_id"]
        self.assertEqual(trip.json()["status"], "planned")

        request = self.client.post(
            "/api/requests",
            headers=shipper_headers,
            json={
                "shipper_name": "Untrusted submitted name",
                "start": "Malekhu",
                "end": "Kalimati",
                "weight": 250,
                "category": "Farming goods",
                "item_description": "Seeds",
                "departure_date": tomorrow,
            },
        )
        self.assertEqual(request.status_code, 200, request.text)
        self.assertEqual(request.json()["request"]["shipper_id"], shipper_id)
        self.assertEqual(request.json()["request"]["shipper_name"], "Registered Shipper")
        request_id = request.json()["request"]["request_id"]
        current_offers = self.client.get(
            f"/api/requests/{request_id}", headers=shipper_headers
        ).json()["waiting_offers"]
        self.assertEqual(current_offers, [])
        driver_candidates = self.client.get(
            f"/api/trips/{trip_id}/requests",
            headers=driver_headers,
        )
        self.assertIn(
            request_id,
            [candidate["request_id"] for candidate in driver_candidates.json()],
        )
        second_same_trip_request = self.client.post(
            "/api/requests",
            headers=shipper_headers,
            json={
                "start": "Malekhu",
                "end": "Kalimati",
                "weight": 300,
                "category": "Industrial items",
                "item_description": "Machine parts",
                "departure_date": tomorrow,
            },
        )
        self.assertEqual(second_same_trip_request.status_code, 200)
        second_same_trip_request_id = second_same_trip_request.json()["request"]["request_id"]

        other_shipper = self.client.post(
            "/api/auth/register",
            json={
                "email": "other-shipper@example.com",
                "password": "other-password-123",
                "password_confirmation": "other-password-123",
                "role": "shipper",
                "name": "Other Shipper",
                "phone": "9822222222",
                "pan_number": "PAN-789",
            },
        )
        self.assertEqual(other_shipper.status_code, 201)
        other_shipper_login = self.client.post(
            "/api/auth/login",
            json={
                "email": "other-shipper@example.com",
                "password": "other-password-123",
            },
        )
        other_shipper_headers = {
            "Authorization": f"Bearer {other_shipper_login.json()['access_token']}"
        }
        self.assertEqual(
            self.client.get("/api/requests", headers=other_shipper_headers).json(),
            [],
        )
        self.assertEqual(
            self.client.get(
                f"/api/requests/{request_id}", headers=other_shipper_headers
            ).status_code,
            404,
        )

        other_driver = self.client.post(
            "/api/auth/register",
            json={
                "email": "other-driver@example.com",
                "password": "other-driver-password-123",
                "password_confirmation": "other-driver-password-123",
                "role": "driver",
                "name": "Other Driver",
                "phone": "9833333333",
                "vehicle_id": "BA 2 PA 4567",
                "load_limit": 4000,
                "license_number": "LICENSE-789",
                "pan_number": "PAN-999",
            },
        )
        self.assertEqual(other_driver.status_code, 201)
        other_driver_login = self.client.post(
            "/api/auth/login",
            json={
                "email": "other-driver@example.com",
                "password": "other-driver-password-123",
            },
        )
        other_driver_headers = {
            "Authorization": f"Bearer {other_driver_login.json()['access_token']}"
        }
        self.assertEqual(
            self.client.get("/api/trips", headers=other_driver_headers).json(),
            [],
        )
        self.assertEqual(
            self.client.get(
                f"/api/trips/{trip_id}/requests", headers=other_driver_headers
            ).status_code,
            404,
        )

        trip_requests = self.client.get(
            f"/api/trips/{trip_id}/requests",
            headers=driver_headers,
        )
        self.assertEqual(trip_requests.json()[0]["shipper_id"], shipper_id)
        first_offer = self.client.post(
            f"/api/trips/{trip_id}/requests/{request_id}/accept",
            headers=driver_headers,
        )
        self.assertEqual(first_offer.json()["request"]["status"], "pending")
        first_selection = self.client.post(
            f"/api/requests/{request_id}/select-driver",
            headers=shipper_headers,
            json={"trip_id": trip_id},
        )
        self.assertEqual(first_selection.json()["request"]["status"], "accepted")

        second_offer = self.client.post(
            f"/api/trips/{trip_id}/requests/{second_same_trip_request_id}/accept",
            headers=driver_headers,
        )
        self.assertEqual(second_offer.json()["request"]["status"], "pending")
        second_selection = self.client.post(
            f"/api/requests/{second_same_trip_request_id}/select-driver",
            headers=shipper_headers,
            json={"trip_id": trip_id},
        )
        self.assertEqual(second_selection.json()["request"]["status"], "accepted")
        self.assertEqual(
            self.client.post(
                f"/api/trips/{trip_id}/requests/{request_id}/pickup",
                headers=driver_headers,
            ).status_code,
            409,
        )
        started_trip = self.client.post(
            f"/api/trips/{trip_id}/start", headers=driver_headers
        )
        self.assertEqual(started_trip.json()["status"], "active")
        still_awaiting_pickup = self.client.get(
            f"/api/requests/{request_id}", headers=shipper_headers
        )
        self.assertEqual(still_awaiting_pickup.json()["request"]["status"], "accepted")
        self.assertEqual(
            still_awaiting_pickup.json()["request"]["assigned_driver_id"], driver_id
        )
        self.assertEqual(
            self.client.post(
                f"/api/trips/{trip_id}/requests/{request_id}/pickup",
                headers=other_driver_headers,
            ).status_code,
            404,
        )
        picked_up = self.client.post(
            f"/api/trips/{trip_id}/requests/{request_id}/pickup",
            headers=driver_headers,
        )
        self.assertEqual(picked_up.json()["status"], "in_transit")
        self.assertIsNotNone(picked_up.json()["picked_up_at"])
        self.assertEqual(
            self.client.post(
                f"/api/trips/{trip_id}/requests/{second_same_trip_request_id}/deliver",
                headers=driver_headers,
            ).status_code,
            409,
        )
        self.assertEqual(
            self.client.get(
                f"/api/requests/{second_same_trip_request_id}",
                headers=shipper_headers,
            ).json()["request"]["status"],
            "accepted",
        )
        delivered = self.client.post(
            f"/api/trips/{trip_id}/requests/{request_id}/deliver",
            headers=driver_headers,
        )
        self.assertEqual(delivered.json()["status"], "delivered")
        self.assertIsNotNone(delivered.json()["delivered_at"])
        self.assertEqual(
            self.client.post(
                f"/api/trips/{trip_id}/complete", headers=driver_headers
            ).status_code,
            409,
        )
        second_picked_up = self.client.post(
            f"/api/trips/{trip_id}/requests/{second_same_trip_request_id}/pickup",
            headers=driver_headers,
        )
        self.assertEqual(second_picked_up.json()["status"], "in_transit")
        second_delivered = self.client.post(
            f"/api/trips/{trip_id}/requests/{second_same_trip_request_id}/deliver",
            headers=driver_headers,
        )
        self.assertEqual(second_delivered.json()["status"], "delivered")
        completed_trip = self.client.post(
            f"/api/trips/{trip_id}/complete", headers=driver_headers
        )
        self.assertEqual(completed_trip.json()["status"], "completed")
        delivered = self.client.get(
            f"/api/requests/{request_id}", headers=shipper_headers
        )
        self.assertEqual(delivered.json()["request"]["status"], "delivered")

        with TestClient(app) as restarted_client:
            saved_trips = restarted_client.get("/api/trips", headers=driver_headers)
            saved_requests = restarted_client.get(
                "/api/requests", headers=shipper_headers
            )
        self.assertEqual(saved_trips.json()[0]["trip_id"], trip_id)
        saved_first_request = next(
            row for row in saved_requests.json() if row["request_id"] == request_id
        )
        self.assertEqual(saved_first_request["status"], "delivered")
        self.assertIsNotNone(saved_first_request["picked_up_at"])
        self.assertIsNotNone(saved_first_request["delivered_at"])
        self.assertEqual(
            self.client.get("/api/requests", headers=driver_headers).status_code,
            403,
        )

        day_after_tomorrow = (
            datetime.date.today() + datetime.timedelta(days=2)
        ).isoformat()
        second_trip = self.client.post(
            "/api/trips",
            headers=driver_headers,
            json={
                "driver_id": driver_id,
                "start": "Malekhu",
                "end": "Kalimati",
                "departure_date": day_after_tomorrow,
            },
        )
        second_request = self.client.post(
            "/api/requests",
            headers=shipper_headers,
            json={
                "start": "Malekhu",
                "end": "Kalimati",
                "weight": 250,
                "category": "Farming goods",
                "item_description": "Feed",
                "departure_date": day_after_tomorrow,
            },
        )
        second_trip_id = second_trip.json()["trip_id"]
        second_request_id = second_request.json()["request"]["request_id"]
        accepted = self.client.post(
            f"/api/trips/{second_trip_id}/requests/{second_request_id}/accept",
            headers=driver_headers,
        )
        self.assertEqual(accepted.json()["request"]["status"], "pending")
        selected = self.client.post(
            f"/api/requests/{second_request_id}/select-driver",
            headers=shipper_headers,
            json={"trip_id": second_trip_id},
        )
        self.assertEqual(selected.json()["request"]["status"], "accepted")
        cancelled_trip = self.client.post(
            f"/api/trips/{second_trip_id}/cancel", headers=driver_headers
        )
        self.assertEqual(cancelled_trip.json()["status"], "cancelled")
        unassigned_request = self.client.get(
            f"/api/requests/{second_request_id}", headers=shipper_headers
        ).json()["request"]
        self.assertEqual(unassigned_request["status"], "pending")
        self.assertIsNone(unassigned_request["trip_id"])
        cancelled_request = self.client.post(
            f"/api/requests/{second_request_id}/cancel",
            headers=shipper_headers,
        )
        self.assertEqual(cancelled_request.json()["status"], "cancelled")


if __name__ == "__main__":
    unittest.main()
