import os
from pathlib import Path
from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent

# Load backend/.env and project-root/.env (env vars already set in OS take precedence)
load_dotenv(BACKEND_DIR / ".env", override=False)
load_dotenv(PROJECT_ROOT / ".env", override=False)

MYSQL_HOST = os.getenv("MYSQL_HOST", "localhost")
MYSQL_PORT = int(os.getenv("MYSQL_PORT", "3306"))
MYSQL_USER = os.getenv("MYSQL_USER", "")
MYSQL_PASSWORD = os.getenv("MYSQL_PASSWORD", "")
MYSQL_DATABASE = os.getenv("MYSQL_DATABASE", "u822437904_map2medic")

DATABASE_URL = os.getenv("DATABASE_URL") or (
    f"mysql+pymysql://{MYSQL_USER}:{MYSQL_PASSWORD}@{MYSQL_HOST}:{MYSQL_PORT}/{MYSQL_DATABASE}?charset=utf8mb4"
)

ALLOWED_ORIGINS_RAW = os.getenv(
    "ALLOWED_ORIGINS",
    "http://localhost:3000,http://127.0.0.1:3000,http://localhost:5173",
)
ALLOWED_ORIGINS = [o.strip().rstrip("/") for o in ALLOWED_ORIGINS_RAW.split(",") if o.strip()]
_app_url = (os.getenv("APP_URL") or "").strip().rstrip("/")
if _app_url and _app_url != "MY_APP_URL" and _app_url not in ALLOWED_ORIGINS:
    ALLOWED_ORIGINS.append(_app_url)

ACCEPTANCE_WINDOW_SECONDS = 20

ACTIVE_PROVIDER_BOOKING_STATUSES = [
    "requested",
    "accepted",
    "enroute",
    "on_the_way",
    "en_route",
    "arriving",
    "arrived",
    "assigned",
    "in_progress",
    "service_started",
    "awaiting_completion_confirmation",
    "awaiting_provider_approval",
    "confirmed",
    "scheduled",
    "pending",
]

PRE_ACCEPTANCE_REDACTION_STATUSES = [
    "requested",
    "searching",
    "assigning",
    "awaiting_provider_approval",
    "reassigning",
    "provider_cancelled",
    "pending",
    "no_provider_available",
]

TERMINAL_BOOKING_STATUSES = ["completed", "cancelled"]
