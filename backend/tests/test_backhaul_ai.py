import datetime
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient

from app import auth
from app.backhaul_ai import category_code, estimate_rate_floor, route_distance_km
from main import app


class BackhaulAIUtilityTests(unittest.TestCase):
    def test_rate_floor_increases_with_detour_and_wait(self):
        base = estimate_rate_floor(0, 0)
        longer_detour = estimate_rate_floor(20, 0)
        longer_wait = estimate_rate_floor(0, 2)

        self.assertGreater(longer_detour["minimum_rate_floor_npr"], base["minimum_rate_floor_npr"])
        self.assertGreater(longer_wait["minimum_rate_floor_npr"], base["minimum_rate_floor_npr"])

    def test_route_distance_uses_the_existing_nepal_road_graph(self):
        self.assertAlmostEqual(
            route_distance_km(["Malekhu", "Dhading", "Naubise"]),
            95.9,
        )

    def test_new_categories_use_existing_synthetic_category_groups(self):
        self.assertEqual(category_code("Food and beverages"), category_code("Farming goods"))
        self.assertEqual(category_code("Construction materials"), category_code("Industrial items"))
        self.assertEqual(category_code("Textiles and garments"), category_code("Industrial items"))
        self.assertEqual(category_code("Electronics and appliances"), category_code("Industrial items"))
        self.assertEqual(category_code("Furniture and household goods"), category_code("Industrial items"))
        self.assertEqual(category_code("Automotive parts"), category_code("Heavy metals"))


class BackhaulAIRecommendationTests(unittest.TestCase):
    def setUp(self):
        self.original_database_path = auth.DATABASE_PATH
        self.database_path = (
            Path(tempfile.gettempdir()) / f"farkada-ai-{uuid4().hex}.sqlite3"
        )
        auth.DATABASE_PATH = self.database_path
        self.client = TestClient(app)
        self.departure_date = (
            datetime.date.today() + datetime.timedelta(days=1)
        ).isoformat()
        self.driver_headers, self.driver_id = self._register(
            "ai-driver@example.com",
            "driver",
        )
        self.shipper_headers, _ = self._register(
            "ai-shipper@example.com",
            "shipper",
        )
        self.other_shipper_headers, _ = self._register(
            "ai-other-shipper@example.com",
            "shipper",
        )

    def tearDown(self):
        self.client.close()
        auth.DATABASE_PATH = self.original_database_path
        for suffix in ("", "-journal", "-wal", "-shm"):
            path = Path(f"{self.database_path}{suffix}")
            if path.exists():
                path.unlink()

    def _register(self, email, role):
        registration = {
            "email": email,
            "password": "backhaul-ai-password-123",
            "password_confirmation": "backhaul-ai-password-123",
            "role": role,
            "name": email.split("@")[0],
            "phone": "9800000000",
            "pan_number": "PAN-AI-123",
        }
        if role == "driver":
            registration.update({
                "vehicle_id": "BA 1 PA 1234",
                "load_limit": 4000,
                "license_number": "LICENSE-AI-123",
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

    def _create_request(self):
        response = self.client.post(
            "/api/requests",
            headers=self.shipper_headers,
            json={
                "start": "Malekhu",
                "end": "Kalimati",
                "weight": 300,
                "category": "Farming goods",
                "item_description": "Synthetic AI test load",
                "departure_date": self.departure_date,
            },
        )
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_ai_suggestions_are_opt_in_and_do_not_assign_the_load(self):
        trip = self._create_trip()
        created = self._create_request()
        request_id = created["request"]["request_id"]
        offered = self.client.post(
            f"/api/trips/{trip['trip_id']}/requests/{request_id}/accept",
            headers=self.driver_headers,
        )
        self.assertEqual(offered.status_code, 200, offered.text)

        response = self.client.post(
            f"/api/requests/{request_id}/ai-recommendations",
            headers=self.shipper_headers,
        )

        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        self.assertEqual(result["model_source"], "synthetic_demo")
        self.assertIn("synthetic", result["disclaimer"].lower())
        self.assertEqual(result["recommendations"][0]["trip_id"], trip["trip_id"])
        recommendation = result["recommendations"][0]
        self.assertGreaterEqual(recommendation["synthetic_match_score_pct"], 0)
        self.assertLessEqual(recommendation["synthetic_match_score_pct"], 100)
        self.assertGreater(recommendation["estimated_trip_hours"], 0)
        self.assertGreater(
            recommendation["minimum_rate_floor_npr"],
            recommendation["estimated_incremental_cost_npr"],
        )

        request_status = self.client.get(
            f"/api/requests/{request_id}",
            headers=self.shipper_headers,
        ).json()
        self.assertEqual(request_status["request"]["status"], "pending")
        self.assertIsNone(request_status["request"]["trip_id"])

    def test_ai_suggestions_are_private_to_the_request_owner(self):
        self._create_trip()
        created = self._create_request()
        request_id = created["request"]["request_id"]

        response = self.client.post(
            f"/api/requests/{request_id}/ai-recommendations",
            headers=self.other_shipper_headers,
        )

        self.assertEqual(response.status_code, 404)

    def test_ai_does_not_recommend_a_trip_that_fails_capacity_checks(self):
        self._create_trip()
        request = self.client.post(
            "/api/requests",
            headers=self.shipper_headers,
            json={
                "start": "Malekhu",
                "end": "Kalimati",
                "weight": 4500,
                "category": "Farming goods",
                "item_description": "Over-capacity AI test load",
                "departure_date": self.departure_date,
            },
        )
        self.assertEqual(request.status_code, 200, request.text)

        response = self.client.post(
            f"/api/requests/{request.json()['request']['request_id']}/ai-recommendations",
            headers=self.shipper_headers,
        )

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["recommendations"], [])


if __name__ == "__main__":
    unittest.main()
