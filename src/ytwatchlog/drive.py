"""Optional: pull scheduled Takeout exports from Google Drive into the exports folder.

Set up a recurring Takeout export ("Add to Drive", every 2 months) once in your
Google account; this module downloads any new Takeout zips it hasn't seen yet.

Requires: pip install '.[google]' and an OAuth client secret JSON
(Desktop app type) from Google Cloud Console with the Drive API enabled.
"""

from __future__ import annotations

from pathlib import Path

_SCOPES = ["https://www.googleapis.com/auth/drive.readonly"]
_TOKEN_FILE = "token.json"


def _get_service(client_secret: Path, token_path: Path):
    from google.auth.transport.requests import Request
    from google.oauth2.credentials import Credentials
    from google_auth_oauthlib.flow import InstalledAppFlow
    from googleapiclient.discovery import build

    creds = None
    if token_path.exists():
        creds = Credentials.from_authorized_user_file(str(token_path), _SCOPES)
    if not creds or not creds.valid:
        if creds and creds.expired and creds.refresh_token:
            creds.refresh(Request())
        else:
            flow = InstalledAppFlow.from_client_secrets_file(str(client_secret), _SCOPES)
            creds = flow.run_local_server(port=0)
        token_path.write_text(creds.to_json())
    return build("drive", "v3", credentials=creds, cache_discovery=False)


def pull_takeout_zips(
    client_secret: Path, exports_dir: Path, name_contains: str = "takeout"
) -> list[str]:
    """Download Takeout .zip files from Drive that aren't already local. Returns names pulled."""
    service = _get_service(client_secret, exports_dir.parent / _TOKEN_FILE)
    exports_dir.mkdir(parents=True, exist_ok=True)

    query = (
        "mimeType='application/zip' and trashed=false and "
        f"name contains '{name_contains}'"
    )
    resp = service.files().list(
        q=query, fields="files(id, name, size)", pageSize=100
    ).execute()

    pulled: list[str] = []
    for f in resp.get("files", []):
        dest = exports_dir / f["name"]
        if dest.exists():
            continue
        request = service.files().get_media(fileId=f["id"])
        from googleapiclient.http import MediaIoBaseDownload

        with open(dest, "wb") as fh:
            downloader = MediaIoBaseDownload(fh, request)
            done = False
            while not done:
                _, done = downloader.next_chunk()
        pulled.append(f["name"])
    return pulled
