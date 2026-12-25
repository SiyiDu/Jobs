import json
import os
import shutil
import subprocess
from pathlib import Path
import re
import time
from types import SimpleNamespace

import jwt
import pytest
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives.asymmetric import rsa
from starlette.testclient import TestClient

from jobs_radar import google_login
from jobs_radar.client_protocol import CURRENT_HEADERS
from jobs_radar.extension_sync import EXTENSION_ID
from jobs_radar.server import create_server

ORIGIN = "https://jobs.example.test"
CLIENT = "test.apps.googleusercontent.com"
OWNER = "12345678"
HEADERS = {**CURRENT_HEADERS, "Origin": ORIGIN}


@pytest.fixture
def site(tmp_path, empty_store, monkeypatch):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setattr(
        google_login.KEYS,
        "get_signing_key_from_jwt",
        lambda _: SimpleNamespace(key=key.public_key()),
    )
    monkeypatch.setenv("JOBS_GOOGLE_CLIENT_ID", CLIENT)
    monkeypatch.setenv("JOBS_GOOGLE_OWNER", OWNER)
    path = tmp_path / "key"
    path.write_bytes(Fernet.generate_key())
    monkeypatch.setenv("JOBS_VAULT_KEY_FILE", str(path))
    with TestClient(
        create_server(empty_store, ORIGIN).streamable_http_app(), base_url=ORIGIN
    ) as client:

        def sign(**extra):
            page = client.get("/login")
            assert page.status_code == 200
            nonce = re.search(r'nonce:"([a-f0-9]+)"', page.text)[1]
            now = int(time.time())
            return {
                "credential": jwt.encode(
                    dict(
                        {
                            "sub": OWNER,
                            "iss": "https://accounts.google.com",
                            "nonce": nonce,
                            "aud": CLIENT,
                            "exp": now + 600,
                            "iat": now,
                        },
                        **extra,
                    ),
                    key,
                    algorithm="RS256",
                )
            }

        yield client, sign


def test_single_owner_and_one_use_challenge(site):
    client, sign = site
    assert client.get("/api/session").json() == {"authenticated": False}
    for extra in [
        {"sub": "87654321"},
        {"nonce": "wrong"},
        {"aud": "other"},
        {"azp": "wrong"},
        {"iss": "other"},
    ]:
        assert (
            client.post(
                "/login/google", headers=HEADERS, data=sign(**extra)
            ).status_code
            == 403
        )
    token = sign()
    challenge = client.cookies["jobs_google"]
    assert client.post("/login/google", data=token).status_code == 403
    assert (
        client.post(
            "/login/google", headers=HEADERS, data=token, follow_redirects=False
        ).status_code
        == 303
    )
    assert client.get("/api/session").json()["authenticated"]
    client.cookies.clear()
    client.cookies.set("jobs_google", challenge)
    assert client.post("/login/google", headers=HEADERS, data=token).status_code == 403


@pytest.fixture
def account_devices(site):
    client, sign = site

    def device(name):
        payload = {
            "device_id": name * 24,
            "extension_id": EXTENSION_ID,
            "profiles": True,
        }
        pair = client.post(
            "/api/extension/connect", headers=HEADERS, json=payload
        ).json()
        grant = client.post(
            "/api/extension/accounts/grant", headers=HEADERS, json=payload
        ).json()
        return pair, grant["account_token"]

    def exchange(token, changes=None, since=0):
        return client.post(
            "/api/extension/accounts",
            headers={**CURRENT_HEADERS, "Authorization": "Bearer " + token},
            json={"changes": changes or [], "since": since},
        )

    client.post("/login/google", headers=HEADERS, data=sign(), follow_redirects=False)
    return client, device, exchange


def test_account_vault_isolated_revocable_and_versioned(account_devices, empty_store):
    client, device, exchange = account_devices
    pair, first = device("a")
    _, second = device("b")
    for forbidden in [pair["token"], pair["profile_token"]]:
        assert exchange(forbidden).status_code == 401
    identifier = '["workday:tenant","owner@example.test"]'
    change = {
        "key": identifier,
        "version": 0,
        "value": {
            "scope": "workday:tenant",
            "email": "owner@example.test",
            "password": "example-only-not-real",
            "mode": "saved",
        },
    }
    assert exchange(first, [change]).json()["revision"] == 1
    assert (
        exchange(second).json()["rows"][identifier]["value"]["password"]
        == change["value"]["password"]
    )
    with empty_store.connect() as c:
        raw = c.execute("SELECT ciphertext FROM account_vault").fetchone()[0]
        assert b"example-only" not in raw and b"owner@example.test" not in raw
    assert (
        exchange(second, [dict(change, value=None, version=1)]).json()["revision"] == 2
    )
    stale = exchange(first, [change], since=2).json()
    assert (
        stale["conflicts"] == [identifier]
        and stale["rows"][identifier]["value"] is None
    )
    assert exchange(first, [dict(change, key="invalid")]).status_code == 400
    client.post(
        "/api/extension/disconnect", headers=HEADERS, json={"device_id": "a" * 24}
    )
    assert exchange(first).status_code == 401
    assert exchange(second).status_code == 200


def test_extension_account_transfer(account_devices):
    """Replay a real second-device response with only in-memory example accounts."""
    runner = (
        Path(__file__).resolve().parent.parent.parent.parent
        / "extensions/speedyapply-local/tests/helpers/account-transfer.mjs"
    )
    if not runner.exists() or not shutil.which("node"):
        pytest.skip("Requires the extension checkout and Node")
    _, device, exchange = account_devices
    _, first = device("a")
    _, second = device("b")
    upload = json.loads(subprocess.check_output(["node", runner, "upload"], timeout=15))
    assert exchange(first, **upload).status_code == 200
    download = exchange(second).json()
    assert len(download["rows"]) == 3
    fixture = json.dumps(download, separators=(",", ":"))
    subprocess.run(
        ["node", runner, "download"], input=fixture, text=True, timeout=15, check=True
    )
    if output := os.getenv("JOBS_SYNTHETIC_TRANSFER_OUTPUT"):
        Path(output).write_text(fixture, encoding="utf-8")
