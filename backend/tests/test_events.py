import asyncio
import datetime
from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest
from uuid import uuid4
from unittest.mock import patch

from app import auth
from app.events import EventHub, event_hub
from fastapi.testclient import TestClient
from main import app, subscribe_to_events


class EventHubTests(unittest.IsolatedAsyncioTestCase):
    async def test_publish_notifies_only_targeted_users_and_coalesces_events(self):
        hub = EventHub()
        driver_subscription = hub.subscribe(10)
        shipper_subscription = hub.subscribe(20)
        try:
            hub.publish([10])
            hub.publish([10])
            await asyncio.wait_for(driver_subscription.queue.get(), timeout=1)
            with self.assertRaises(asyncio.TimeoutError):
                await asyncio.wait_for(driver_subscription.queue.get(), timeout=0.01)
            with self.assertRaises(asyncio.TimeoutError):
                await asyncio.wait_for(shipper_subscription.queue.get(), timeout=0.01)
        finally:
            hub.unsubscribe(driver_subscription)
            hub.unsubscribe(shipper_subscription)


class EventStreamTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.original_database_path = auth.DATABASE_PATH
        self.database_path = Path(tempfile.gettempdir()) / f"farkada-{uuid4().hex}.sqlite3"
        auth.DATABASE_PATH = self.database_path
        auth.register_user(
            email="events@example.com",
            role="driver",
            name="Event Driver",
            phone="9800000000",
            vehicle_id="BA 1 PA 1234",
            load_limit=3000,
            license_number="LICENSE-123",
            pan_number="PAN-123",
            password="events-password-123",
        )
        self.user_id = auth.get_registered_user("events@example.com")["id"]

    def tearDown(self):
        auth.DATABASE_PATH = self.original_database_path
        for suffix in ("", "-journal", "-wal", "-shm"):
            path = Path(f"{self.database_path}{suffix}")
            if path.exists():
                path.unlink()

    async def test_authenticated_stream_sends_connect_and_data_changed_events(self):
        response = await subscribe_to_events(
            {
                "sub": "events@example.com",
                "exp": (
                    datetime.datetime.now(datetime.timezone.utc)
                    + datetime.timedelta(hours=1)
                ).timestamp(),
            }
        )
        self.assertEqual(response.media_type, "text/event-stream")
        stream = response.body_iterator
        self.assertEqual(
            await anext(stream),
            "event: connected\ndata: {}\n\n",
        )
        event_hub.publish([self.user_id])
        self.assertEqual(
            await asyncio.wait_for(anext(stream), timeout=1),
            "event: data_changed\ndata: {}\n\n",
        )
        await stream.aclose()


class MutationNotificationTests(unittest.TestCase):
    def setUp(self):
        self.original_database_path = auth.DATABASE_PATH
        self.database_path = Path(tempfile.gettempdir()) / f"farkada-{uuid4().hex}.sqlite3"
        auth.DATABASE_PATH = self.database_path
        self.client = TestClient(app)

        driver = self.client.post(
            "/api/auth/register",
            json={
                "email": "stream-driver@example.com",
                "password": "stream-driver-password",
                "password_confirmation": "stream-driver-password",
                "role": "driver",
                "name": "Stream Driver",
                "phone": "9800000000",
                "vehicle_id": "BA 1 PA 1234",
                "load_limit": 3000,
                "license_number": "LICENSE-123",
                "pan_number": "PAN-123",
            },
        )
        shipper = self.client.post(
            "/api/auth/register",
            json={
                "email": "stream-shipper@example.com",
                "password": "stream-shipper-password",
                "password_confirmation": "stream-shipper-password",
                "role": "shipper",
                "name": "Stream Shipper",
                "phone": "9811111111",
                "pan_number": "PAN-456",
            },
        )
        self.assertEqual(driver.status_code, 201)
        self.assertEqual(shipper.status_code, 201)
        self.driver_id = driver.json()["driver_id"]
        self.driver_user_id = auth.get_registered_user("stream-driver@example.com")["id"]
        self.shipper_user_id = auth.get_registered_user("stream-shipper@example.com")["id"]
        driver_login = self.client.post(
            "/api/auth/login",
            json={
                "email": "stream-driver@example.com",
                "password": "stream-driver-password",
            },
        )
        shipper_login = self.client.post(
            "/api/auth/login",
            json={
                "email": "stream-shipper@example.com",
                "password": "stream-shipper-password",
            },
        )
        self.driver_headers = {
            "Authorization": f"Bearer {driver_login.json()['access_token']}"
        }
        self.shipper_headers = {
            "Authorization": f"Bearer {shipper_login.json()['access_token']}"
        }
        self.departure_date = (
            datetime.date.today() + datetime.timedelta(days=1)
        ).isoformat()

    def tearDown(self):
        self.client.close()
        auth.DATABASE_PATH = self.original_database_path
        for suffix in ("", "-journal", "-wal", "-shm"):
            path = Path(f"{self.database_path}{suffix}")
            if path.exists():
                path.unlink()

    def test_trip_creation_and_acceptance_notify_both_owners_after_commit(self):
        request = self.client.post(
            "/api/requests",
            headers=self.shipper_headers,
            json={
                "start": "Malekhu",
                "end": "Kalimati",
                "weight": 250,
                "category": "Farming goods",
                "item_description": "Seeds",
                "departure_date": self.departure_date,
            },
        )
        request_id = request.json()["request"]["request_id"]
        notifications = []

        def capture_notification(user_ids):
            with closing(sqlite3.connect(self.database_path)) as connection:
                status = connection.execute(
                    "SELECT status FROM transport_requests WHERE request_id = ?",
                    (request_id,),
                ).fetchone()[0]
                offer_count = connection.execute(
                    "SELECT COUNT(*) FROM request_driver_offers WHERE request_id = ?",
                    (request_id,),
                ).fetchone()[0]
            notifications.append((set(user_ids), status, offer_count))

        with patch.object(event_hub, "publish", side_effect=capture_notification):
            trip = self.client.post(
                "/api/trips",
                headers=self.driver_headers,
                json={
                    "driver_id": self.driver_id,
                    "start": "Malekhu",
                    "end": "Kalimati",
                    "departure_date": self.departure_date,
                },
            )
        self.assertEqual(trip.status_code, 200)
        self.assertEqual(
            notifications[-1],
            ({self.driver_user_id, self.shipper_user_id}, "pending", 0),
        )

        second_notifications = []

        def capture_second_notification(user_ids):
            with closing(sqlite3.connect(self.database_path)) as connection:
                status = connection.execute(
                    "SELECT status FROM transport_requests WHERE item_description = ?",
                    ("Machine parts",),
                ).fetchone()[0]
                offer_count = connection.execute(
                    """
                    SELECT COUNT(*) FROM request_driver_offers
                    WHERE request_id = (
                        SELECT request_id FROM transport_requests
                        WHERE item_description = ?
                    )
                    """,
                    ("Machine parts",),
                ).fetchone()[0]
            second_notifications.append((set(user_ids), status, offer_count))

        with patch.object(
            event_hub, "publish", side_effect=capture_second_notification
        ):
            second_request = self.client.post(
                "/api/requests",
                headers=self.shipper_headers,
                json={
                    "start": "Malekhu",
                    "end": "Kalimati",
                    "weight": 250,
                    "category": "Industrial items",
                    "item_description": "Machine parts",
                    "departure_date": self.departure_date,
                },
            )
        self.assertEqual(second_request.status_code, 200)
        self.assertEqual(
            second_notifications[-1],
            ({self.driver_user_id, self.shipper_user_id}, "pending", 0),
        )

        with patch.object(event_hub, "publish", side_effect=capture_notification):
            accepted = self.client.post(
                f"/api/trips/{trip.json()['trip_id']}/requests/{request_id}/accept",
                headers=self.driver_headers,
            )
        self.assertEqual(accepted.status_code, 200)
        self.assertEqual(
            notifications[-1],
            ({self.driver_user_id, self.shipper_user_id}, "pending", 1),
        )

        with patch.object(event_hub, "publish", side_effect=capture_notification):
            selected = self.client.post(
                f"/api/requests/{request_id}/select-driver",
                headers=self.shipper_headers,
                json={"trip_id": trip.json()["trip_id"]},
            )
        self.assertEqual(selected.status_code, 200, selected.text)
        self.assertEqual(
            notifications[-1],
            ({self.driver_user_id, self.shipper_user_id}, "accepted", 0),
        )
