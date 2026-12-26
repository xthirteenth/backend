#!/usr/bin/env python3
"""Create private local templates once. No installation, no API calls."""
from pathlib import Path
import os
import base64
import secrets

root = Path(__file__).resolve().parent
paths = [root / ".env", root / "subpage.env"]
if any(p.exists() or p.is_symlink() for p in paths):
    raise SystemExit("Local env already exists; refusing to overwrite it.")
os.umask(0o077)
values = {
    "APP_CRYPT_KEY": base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii"),
    "APP_JWT_SECRET": secrets.token_hex(48),
    "CABINET_PROXY_SECRET": secrets.token_hex(32),
    "DATABASE_PASSWORD": secrets.token_hex(32),
    "REDIS_PASSWORD": secrets.token_hex(32),
    "REMNAWAVE_WEBHOOK_SECRET": secrets.token_hex(32),
}
for dest, src in ((paths[0], ".env.example"), (paths[1], "subpage.env.example")):
    text = (root / src).read_text()
    for key, value in values.items():
        text = text.replace(f"{key}=CHANGE_ME\n", f"{key}={value}\n")
    with dest.open("x") as f:
        f.write(text)
print("Created private .env and subpage.env. Set two DEV API tokens; copy webhook secret privately into DEV panel env.")
