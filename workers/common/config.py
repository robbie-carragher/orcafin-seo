"""Shared config, database connection, and token encryption."""
import os
from pathlib import Path

import psycopg
from cryptography.fernet import Fernet
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[2]
load_dotenv(ROOT / ".env")

GSC_SCOPES = [
    "https://www.googleapis.com/auth/webmasters.readonly",
    "https://www.googleapis.com/auth/analytics.readonly",
    "openid",
    "https://www.googleapis.com/auth/userinfo.email",
]


def require(name: str) -> str:
    value = os.getenv(name)
    if not value:
        raise SystemExit(f"Missing {name} in .env")
    return value


def db() -> psycopg.Connection:
    # Use the Supabase direct or session-pooler connection string (port 5432).
    return psycopg.connect(require("DATABASE_URL"), autocommit=False)


def fernet() -> Fernet:
    return Fernet(require("TOKEN_ENCRYPTION_KEY").encode())


def encrypt(text: str) -> str:
    return fernet().encrypt(text.encode()).decode()


def decrypt(token: str) -> str:
    return fernet().decrypt(token.encode()).decode()
