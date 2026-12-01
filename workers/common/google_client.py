"""Builds authorized Google API clients from the stored, encrypted refresh token."""
from google.oauth2.credentials import Credentials
from google.auth.transport.requests import Request
from googleapiclient.discovery import build

from .config import GSC_SCOPES, db, decrypt, require


def load_credentials(account_email: str | None = None) -> Credentials:
    with db() as conn:
        row = conn.execute(
            "select refresh_token_encrypted from google_credentials "
            + ("where account_email = %s " if account_email else "")
            + "order by updated_at desc limit 1",
            (account_email,) if account_email else (),
        ).fetchone()
    if not row:
        raise SystemExit("No Google credentials stored. Run: python -m workers.auth_google")

    creds = Credentials(
        token=None,
        refresh_token=decrypt(row[0]),
        token_uri="https://oauth2.googleapis.com/token",
        client_id=require("GOOGLE_CLIENT_ID"),
        client_secret=require("GOOGLE_CLIENT_SECRET"),
        scopes=GSC_SCOPES,
    )
    creds.refresh(Request())
    return creds


def search_console(creds: Credentials):
    return build("searchconsole", "v1", credentials=creds, cache_discovery=False)
