import datetime
import hashlib
import hmac
import os
import sqlite3
from pathlib import Path
from typing import Optional
import jwt
from fastapi import HTTPException, Depends
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials

SECRET_KEY = "farkada-ai-hackathon-secret-change-in-prod"
ALGORITHM = "HS256"
DATABASE_PATH = Path(__file__).with_name("users.sqlite3")
PASSWORD_HASH_ITERATIONS = 310_000

security = HTTPBearer()

# Demo users (password is hashed or kept simple for the MVP)
USERS = {
    "shipper@farkada.ai": {
        "password": "password123",
        "role": "shipper",
        "name": "Sita Gurung",
        "location": "Malekhu",
    },
    "driver@farkada.ai": {
        "password": "password123",
        "role": "driver",
        "name": "Ram Thapa",
        "driver_id": "DRV-025",
    },
}


def initialize_database() -> None:
    with sqlite3.connect(DATABASE_PATH) as connection:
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
                driver_id TEXT UNIQUE
            )
            """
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
    if normalized_email in USERS:
        raise sqlite3.IntegrityError("Email belongs to a demo account.")
    initialize_database()
    with sqlite3.connect(DATABASE_PATH) as connection:
        cursor = connection.execute(
            """
            INSERT INTO users (
                email, role, name, phone, vehicle_id, load_limit,
                license_number, pan_number, password_hash, driver_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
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
        driver_id = f"DRV-REG-{user_id:06d}" if role == "driver" else None
        if driver_id:
            connection.execute(
                "UPDATE users SET driver_id = ? WHERE id = ?", (driver_id, user_id)
            )
        return {
            "email": normalized_email,
            "role": role,
            "name": name.strip(),
            "driver_id": driver_id,
        }


def get_registered_drivers() -> list[dict]:
    initialize_database()
    with sqlite3.connect(DATABASE_PATH) as connection:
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


def authenticate_user(email: str, password: str) -> Optional[dict]:
    normalized_email = email.lower().strip()
    demo_user = USERS.get(normalized_email)
    if demo_user and demo_user["password"] == password:
        return {"email": normalized_email, **demo_user}

    initialize_database()
    with sqlite3.connect(DATABASE_PATH) as connection:
        row = connection.execute(
            """
            SELECT email, role, name, driver_id, password_hash
            FROM users
            WHERE email = ?
            """,
            (normalized_email,),
        ).fetchone()
    if not row or not verify_password(password, row[4]):
        return None
    return {
        "email": row[0],
        "role": row[1],
        "name": row[2],
        "driver_id": row[3],
    }


def create_access_token(user: dict) -> str:
    payload = {
        "sub": user["email"],
        "role": user["role"],
        "name": user["name"],
        "driver_id": user.get("driver_id"),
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