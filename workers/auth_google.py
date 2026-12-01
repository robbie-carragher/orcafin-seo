"""One-time Google sign-in.

Opens a browser, you approve read-only Search Console + Analytics access, and the
refresh token is encrypted and stored. Then every GSC property your account can see
is registered in the `properties` table.

Run:  python -m workers.auth_google
"""
from google_auth_oauthlib.flow import InstalledAppFlow
from googleapiclient.discovery import build

from .common.config import GSC_SCOPES, db, encrypt, require


def main() -> None:
    client_config = {
        "installed": {
            "client_id": require("GOOGLE_CLIENT_ID"),
            "client_secret": require("GOOGLE_CLIENT_SECRET"),
            "auth_uri": "https://accounts.google.com/o/oauth2/auth",
            "token_uri": "https://oauth2.googleapis.com/token",
            "redirect_uris": ["http://localhost"],
        }
    }
    flow = InstalledAppFlow.from_client_config(client_config, scopes=GSC_SCOPES)
    # access_type=offline + prompt=consent guarantees a refresh token is returned.
    creds = flow.run_local_server(port=0, access_type="offline", prompt="consent")
    if not creds.refresh_token:
        raise SystemExit("Google did not return a refresh token. Remove the app at "
                         "myaccount.google.com/permissions and run again.")

    email = build("oauth2", "v2", credentials=creds, cache_discovery=False) \
        .userinfo().get().execute()["email"]

    sites = build("searchconsole", "v1", credentials=creds, cache_discovery=False) \
        .sites().list().execute().get("siteEntry", [])

    with db() as conn:
        conn.execute(
            """
            insert into google_credentials (account_email, refresh_token_encrypted, scopes)
            values (%s, %s, %s)
            on conflict (account_email) do update
              set refresh_token_encrypted = excluded.refresh_token_encrypted,
                  scopes = excluded.scopes,
                  updated_at = now()
            """,
            (email, encrypt(creds.refresh_token), GSC_SCOPES),
        )
        added = 0
        for s in sites:
            if s["permissionLevel"] == "siteUnverifiedUser":
                continue
            url = s["siteUrl"]
            domain = url.removeprefix("sc-domain:").removeprefix("https://") \
                        .removeprefix("http://").strip("/")
            cur = conn.execute(
                """
                insert into properties (domain, gsc_site_url, gsc_permission)
                values (%s, %s, %s)
                on conflict (gsc_site_url) do update set gsc_permission = excluded.gsc_permission
                returning (xmax = 0)
                """,
                (domain, url, s["permissionLevel"]),
            )
            added += int(cur.fetchone()[0])
        conn.commit()

    print(f"Signed in as {email}. {len(sites)} Search Console properties found, {added} new.")
    for s in sorted(sites, key=lambda x: x["siteUrl"]):
        print(f"  {s['permissionLevel']:<20} {s['siteUrl']}")
    print("\nNext: link properties to clients (see README), then run "
          "python -m workers.gsc_ingest")


if __name__ == "__main__":
    main()
