import sqlite3
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

from app import auth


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


if __name__ == "__main__":
    unittest.main()
