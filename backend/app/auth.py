import datetime
import hashlib
import hmac
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator, Optional
import jwt
from fastapi import HTTPException, Depends
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials

SECRET_KEY = "farkada-ai-hackathon-secret-change-in-prod"
ALGORITHM = "HS256"
DATABASE_PATH = Path(__file__).with_name("users.sqlite3")
PASSWORD_HASH_ITERATIONS = 310_000

security = HTTPBearer()


@contextmanager
def database_connection() -> Iterator[sqlite3.Connection]:
    connection = sqlite3.connect(DATABASE_PATH)
    try:
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        with connection:
            yield connection
    finally:
        connection.close()


def initialize_database() -> None:
    with database_connection() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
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
                driver_id TEXT UNIQUE,
                shipper_id TEXT
            )
            """
        )
        columns = {
            row[1] for row in connection.execute("PRAGMA table_info(users)").fetchall()
        }
        if "shipper_id" not in columns:
            connection.execute("ALTER TABLE users ADD COLUMN shipper_id TEXT")
        connection.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS users_shipper_id_unique "
            "ON users(shipper_id)"
        )
        shipper_rows = connection.execute(
            "SELECT id FROM users WHERE role = 'shipper' AND shipper_id IS NULL"
        ).fetchall()
        for (user_id,) in shipper_rows:
            connection.execute(
                "UPDATE users SET shipper_id = ? WHERE id = ?",
                (f"SHP-{user_id:05d}", user_id),
            )
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS trips (
                trip_id TEXT PRIMARY KEY,
                driver_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                start TEXT NOT NULL,
                end TEXT NOT NULL,
                route_json TEXT NOT NULL,
                stop_order_json TEXT NOT NULL DEFAULT '[]',
                departure_date TEXT NOT NULL,
                starting_weight REAL NOT NULL,
                max_weight REAL NOT NULL,
                status TEXT NOT NULL CHECK (
                    status IN ('planned', 'active', 'completed', 'cancelled')
                ),
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS trips_driver_status_date
                ON trips(driver_user_id, status, departure_date);

            CREATE TABLE IF NOT EXISTS transport_requests (
                request_id TEXT PRIMARY KEY,
                shipper_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                trip_id TEXT REFERENCES trips(trip_id) ON DELETE SET NULL,
                start TEXT NOT NULL,
                end TEXT NOT NULL,
                route_json TEXT NOT NULL,
                weight REAL NOT NULL CHECK (weight > 0),
                category TEXT NOT NULL,
                item_description TEXT NOT NULL,
                departure_date TEXT NOT NULL,
                status TEXT NOT NULL CHECK (
                    status IN ('pending', 'accepted', 'in_transit', 'delivered', 'cancelled')
                ),
                picked_up_at TEXT,
                delivered_at TEXT,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS requests_shipper_status_date
                ON transport_requests(shipper_user_id, status, departure_date);
            CREATE INDEX IF NOT EXISTS requests_trip_status
                ON transport_requests(trip_id, status);
            CREATE TABLE IF NOT EXISTS request_driver_offers (
                request_id TEXT NOT NULL
                    REFERENCES transport_requests(request_id) ON DELETE CASCADE,
                trip_id TEXT NOT NULL REFERENCES trips(trip_id) ON DELETE CASCADE,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (request_id, trip_id)
            );
            CREATE INDEX IF NOT EXISTS request_driver_offers_trip
                ON request_driver_offers(trip_id, request_id);
            CREATE TABLE IF NOT EXISTS trip_live_locations (
                trip_id TEXT PRIMARY KEY REFERENCES trips(trip_id) ON DELETE CASCADE,
                latitude REAL NOT NULL,
                longitude REAL NOT NULL,
                accuracy_meters REAL,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            """
        )
        trip_columns = {
            row[1] for row in connection.execute("PRAGMA table_info(trips)").fetchall()
        }
        if "stop_order_json" not in trip_columns:
            connection.execute(
                "ALTER TABLE trips ADD COLUMN stop_order_json TEXT NOT NULL DEFAULT '[]'"
            )
        request_columns = {
            row[1]
            for row in connection.execute(
                "PRAGMA table_info(transport_requests)"
            ).fetchall()
        }
        if "picked_up_at" not in request_columns:
            connection.execute(
                "ALTER TABLE transport_requests ADD COLUMN picked_up_at TEXT"
            )
        if "delivered_at" not in request_columns:
            connection.execute(
                "ALTER TABLE transport_requests ADD COLUMN delivered_at TEXT"
            )
        for column_name, column_type in (
            ("start_lat", "REAL"),
            ("start_lng", "REAL"),
            ("start_label", "TEXT"),
            ("end_lat", "REAL"),
            ("end_lng", "REAL"),
            ("end_label", "TEXT"),
        ):
            if column_name not in request_columns:
                connection.execute(
                    f"ALTER TABLE transport_requests ADD COLUMN {column_name} {column_type}"
                )


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    password_hash = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, PASSWORD_HASH_ITERATIONS
    )
    return f"pbkdf2_sha256${PASSWORD_HASH_ITERATIONS}${salt.hex()}${password_hash.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        algorithm, iterations, salt_hex, hash_hex = stored_hash.split("$")
        if algorithm != "pbkdf2_sha256":
            return False
        password_hash = hashlib.pbkdf2_hmac(
            "sha256",
            password.encode("utf-8"),
            bytes.fromhex(salt_hex),
            int(iterations),
        )
        return hmac.compare_digest(password_hash.hex(), hash_hex)
    except (ValueError, TypeError):
        return False


def register_user(
    *,
    email: str,
    role: str,
    name: str,
    phone: str,
    vehicle_id: Optional[str],
    load_limit: Optional[float],
    license_number: Optional[str],
    pan_number: str,
    password: str,
) -> dict:
    normalized_email = email.lower().strip()
    initialize_database()
    with database_connection() as connection:
        cursor = connection.execute(
            """
            INSERT INTO users (
                email, role, name, phone, vehicle_id, load_limit,
                license_number, pan_number, password_hash, driver_id, shipper_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
            """,
            (
                normalized_email,
                role,
                name.strip(),
                phone.strip(),
                vehicle_id.strip() if vehicle_id else None,
                load_limit,
                license_number.strip() if license_number else None,
                pan_number.strip(),
                hash_password(password),
            ),
        )
        user_id = cursor.lastrowid
        driver_id = f"DRV-{user_id:05d}" if role == "driver" else None
        shipper_id = f"SHP-{user_id:05d}" if role == "shipper" else None
        if driver_id or shipper_id:
            connection.execute(
                "UPDATE users SET driver_id = ?, shipper_id = ? WHERE id = ?",
                (driver_id, shipper_id, user_id),
            )
        return {
            "email": normalized_email,
            "role": role,
            "name": name.strip(),
            "driver_id": driver_id,
            "shipper_id": shipper_id,
        }


def get_registered_drivers() -> list[dict]:
    initialize_database()
    with database_connection() as connection:
        rows = connection.execute(
            """
            SELECT driver_id, load_limit, name, vehicle_id
            FROM users
            WHERE role = 'driver'
            ORDER BY id
            """
        ).fetchall()
    return [
        {
            "driver_id": driver_id,
            "current_weight": 0,
            "max_weight": load_limit,
            "name": name,
            "vehicle_id": vehicle_id,
            "start": "",
            "end": "",
        }
        for driver_id, load_limit, name, vehicle_id in rows
    ]


def get_registered_user(email: str) -> Optional[dict]:
    initialize_database()
    with database_connection() as connection:
        row = connection.execute(
            """
            SELECT id, email, role, name, phone, vehicle_id, load_limit,
                license_number, pan_number, driver_id, shipper_id
            FROM users
            WHERE email = ?
            """,
            (email.lower().strip(),),
        ).fetchone()
    if not row:
        return None
    return {
        "id": row[0],
        "email": row[1],
        "role": row[2],
        "name": row[3],
        "phone": row[4],
        "vehicle_id": row[5],
        "load_limit": row[6],
        "license_number": row[7],
        "pan_number": row[8],
        "driver_id": row[9],
        "shipper_id": row[10],
    }


def authenticate_user(email: str, password: str) -> Optional[dict]:
    normalized_email = email.lower().strip()
    initialize_database()
    with database_connection() as connection:
        row = connection.execute(
            """
            SELECT email, role, name, driver_id, shipper_id, password_hash
            FROM users
            WHERE email = ?
            """,
            (normalized_email,),
        ).fetchone()
    if not row or not verify_password(password, row[5]):
        return None
    return {
        "email": row[0],
        "role": row[1],
        "name": row[2],
        "driver_id": row[3],
        "shipper_id": row[4],
    }


def create_access_token(user: dict) -> str:
    payload = {
        "sub": user["email"],
        "role": user["role"],
        "name": user["name"],
        "driver_id": user.get("driver_id"),
        "shipper_id": user.get("shipper_id"),
        "exp": datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=12),
    }
    return jwt.encode(payload, SECRET_KEY, algorithm=ALGORITHM)


def get_current_user(credentials: HTTPAuthorizationCredentials = Depends(security)) -> dict:
    token = credentials.credentials
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        return payload
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Token expired. Please log in again.")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="Invalid authentication token.")