"""Single owner, per-device grants. No vault data in Profile, MCP or idempotency logs."""

import hashlib
import json
import os
import secrets
import time
from pathlib import Path
from typing import Literal

from cryptography.fernet import Fernet, InvalidToken
from pydantic import Field

from .http_routes import RequestModel, json_response


class Account(RequestModel):
    email: str = Field(max_length=320)
    scope: str = Field(max_length=600)
    useProfileEmail: bool = False
    provider: Literal["", "email", "google", "linkedin", "apple"] = ""
    mode: Literal["default", "own", "unknown", "saved"] = "unknown"
    password: str = Field(default="", max_length=1024)


class Change(RequestModel):
    key: str = Field(min_length=1, max_length=1200)
    version: int = Field(ge=0)
    value: Account | None


class Exchange(RequestModel):
    since: int = Field(ge=0)
    changes: list[Change] = Field(max_length=200)


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def cipher():
    path = os.getenv("JOBS_VAULT_KEY_FILE")
    if not path:
        return None
    try:
        return Fernet(Path(path).read_bytes().strip())
    except (OSError, ValueError):
        return None


def register_accounts(api, store, owner_write):
    from .extension_sync import EXTENSION_ID
    from .google_login import session_prefix
    from .web_inputs import PairRequest

    if os.getenv("JOBS_REQUIRE_OWNER_LOGIN") == "1" and not cipher():
        raise RuntimeError("Configure a readable vault key before activation")

    # Upgrading a logged-in device must not rotate the Profile/receipt grants
    # or clear pending application data in another browser tab.
    @api.route(
        "/api/extension/accounts/grant",
        ["POST"],
        owner_write,
        PairRequest,
        max_bytes=1000,
    )
    def grant(request, payload, principal):
        if not session_prefix() or payload.extension_id != EXTENSION_ID or not cipher():
            return json_response({"error": "Account sync unavailable"}, 403)
        secret = secrets.token_urlsafe(48)
        with store.connect(True) as db:
            device = db.execute(
                "SELECT token_hash FROM extension_devices WHERE device_id=? AND revoked=0 AND expires>?",
                (payload.device_id, time.time()),
            ).fetchone()
            if not device:
                return json_response({"error": "Connect this device first"}, 403)
            db.execute(
                "INSERT OR REPLACE INTO account_grants VALUES(?,?,?)",
                (payload.device_id, device[0], digest(secret)),
            )
        return {"account_token": secret}

    def authorize(request):
        scheme, _, token = request.headers.get("authorization", "").partition(" ")
        if scheme == "Bearer" and len(token) == 64:
            return digest(token)
        return None

    @api.route(
        "/api/extension/accounts", ["POST"], authorize, Exchange, max_bytes=1024 * 1024
    )
    def exchange(request, payload, principal):
        with store.connect(True) as db:
            device = db.execute(
                """SELECT 1 FROM account_grants g JOIN extension_devices d USING(device_id)
                WHERE g.grant_hash=? AND g.device_hash=d.token_hash AND d.revoked=0 AND d.expires>?""",
                (principal, time.time()),
            ).fetchone()
            if not device:
                return json_response({"error": "Device authorization expired"}, 401)
            crypt = cipher()
            if not crypt:
                return json_response({"error": "Account sync unavailable"}, 503)
            old = db.execute(
                "SELECT ciphertext FROM account_vault WHERE id=1"
            ).fetchone()
            try:
                state = (
                    json.loads(crypt.decrypt(old[0]))
                    if old
                    else {"revision": 0, "rows": {}}
                )
            except InvalidToken:
                return json_response({"error": "Account storage unavailable"}, 503)
            rows = state["rows"]
            conflicts = []
            before = state["revision"]
            changed = {change.key for change in payload.changes}
            if len(changed) != len(payload.changes):
                raise ValueError()
            for change in payload.changes:
                value = change.value.model_dump() if change.value else None
                if change.key != "default":
                    pair = json.loads(change.key)
                    if (
                        not isinstance(pair, list)
                        or len(pair) != 2
                        or not all(isinstance(part, str) and part for part in pair)
                        or json.dumps(pair, ensure_ascii=False, separators=(",", ":"))
                        != change.key
                    ):
                        raise ValueError()
                if value:
                    if change.key == "default":
                        if value["scope"]:
                            raise ValueError()
                    elif (
                        not value["scope"]
                        or not value["email"]
                        or pair != [value["scope"], value["email"].strip().lower()]
                    ):
                        raise ValueError()
                current = rows.get(change.key, {"version": 0, "value": None})
                if value == current["value"]:
                    continue
                if change.version != current["version"]:
                    conflicts.append(change.key)
                    continue
                state["revision"] += 1
                rows[change.key] = {"version": state["revision"], "value": value}
            if before != state["revision"]:
                raw = json.dumps(
                    state, ensure_ascii=False, separators=(",", ":")
                ).encode()
                if len(raw) > 4 * 1024 * 1024:
                    raise ValueError()
                db.execute(
                    "INSERT OR REPLACE INTO account_vault VALUES(1,?)",
                    (crypt.encrypt(raw),),
                )
            since = payload.since if payload.since <= before else 0
            return {
                "revision": state["revision"],
                "conflicts": conflicts,
                "rows": {
                    k: v
                    for k, v in rows.items()
                    if v["version"] > since or k in changed
                },
            }
