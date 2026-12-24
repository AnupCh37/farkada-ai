import datetime
from typing import Optional
import jwt
from fastapi import HTTPException, Depends
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials

SECRET_KEY = "farkada-ai-hackathon-secret-change-in-prod"
ALGORITHM = "HS256"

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


def authenticate_user(email: str, password: str) -> Optional[dict]:
    user = USERS.get(email.lower().strip())
    if not user or user["password"] != password:
        return None
    return {"email": email.lower().strip(), **user}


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