"""Check Jobs over HTTP. Use --browser for real owner consent and a temporary read grant."""

import argparse
import base64
import hashlib
import json
import os
import re
import secrets
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlsplit

import httpx


def browser_code(client, server, origin, client_id, redirect, challenge):
    state = secrets.token_urlsafe(32)
    authorization = client.get(
        "/authorize",
        params={
            "client_id": client_id,
            "response_type": "code",
            "redirect_uri": redirect,
            "scope": "jobs:read",
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "state": state,
            "resource": origin + "/mcp",
        },
    )
    consent = authorization.headers["location"]
    assert consent.startswith(origin + "/consent?request=")
    anonymous = client.get(consent)
    assert anonymous.status_code == 303 and anonymous.headers["location"].startswith(
        "/login?request="
    )
    code = None

    class Callback(BaseHTTPRequestHandler):
        timeout = 5

        def log_message(self, *args):
            pass  # The callback URL contains a one-use code.

        def do_GET(self):
            nonlocal code
            target = urlsplit(self.path)
            query = parse_qs(target.query)
            if self.headers.get("Host") != urlsplit(redirect).netloc:
                self.send_error(400)
                return
            if target.path == "/start":
                self.send_response(303)
                self.send_header("Location", consent)
            elif (
                target.path == "/callback"
                and query.get("state") == [state]
                and query.get("iss") == [origin + "/"]
                and len(query.get("code", [])) == 1
            ):
                code = query["code"][0]
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
            else:
                self.send_error(400)
                return
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.end_headers()
            if code:
                self.wfile.write(
                    b'<script>history.replaceState(null,"","/done")</script>Jobs received the callback. You can close this tab.'
                )

    server.RequestHandlerClass = Callback
    server.timeout = 1
    print(
        "Open in your Jobs browser",
        redirect.removesuffix("/callback") + "/start",
        flush=True,
    )
    deadline = time.monotonic() + 240
    while not code and time.monotonic() < deadline:
        server.handle_request()
    if not code:
        raise TimeoutError("Owner consent not received")
    return code


def check_mcp(client, origin, result):
    with HTTPServer(("127.0.0.1", 0), BaseHTTPRequestHandler) as server:
        redirect = f"http://127.0.0.1:{server.server_port}/callback"
        registration = client.post(
            "/register",
            json={
                "client_name": "Jobs temporary deployment smoke",
                "redirect_uris": [redirect],
                "token_endpoint_auth_method": "none",
                "grant_types": ["authorization_code", "refresh_token"],
                "response_types": ["code"],
                "scope": "jobs:read",
            },
        )
        registration.raise_for_status()
        client_id = registration.json()["client_id"]
        verifier = secrets.token_urlsafe(48)
        challenge = (
            base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
            .rstrip(b"=")
            .decode()
        )
        code = browser_code(client, server, origin, client_id, redirect, challenge)
    response = client.post(
        "/token",
        data={
            "grant_type": "authorization_code",
            "client_id": client_id,
            "code": code,
            "redirect_uri": redirect,
            "code_verifier": verifier,
            "resource": origin + "/mcp",
        },
    )
    response.raise_for_status()
    token = response.json()
    access, refresh = token["access_token"], token["refresh_token"]
    try:
        assert token["scope"] == "jobs:read"

        def rpc(method, params=None):
            response = client.post(
                "/mcp",
                headers={
                    "Authorization": "Bearer " + access,
                    "Accept": "application/json, text/event-stream",
                },
                json={
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": method,
                    "params": params or {},
                },
            )
            response.raise_for_status()
            data = response.json()
            assert "error" not in data, "MCP protocol error"
            return data["result"]

        initialized = rpc(
            "initialize",
            {
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": {"name": "deployment-smoke", "version": "1"},
            },
        )
        tools = rpc("tools/list")["tools"]
        names = {tool["name"] for tool in tools}
        assert {
            "get_profiles",
            "change_application_record",
            "list_application_states",
        } <= names
        assert (
            not {
                "finish_recruiting_sync",
                "get_recruiting_sync_state",
                "record_unmatched_recruiting_email",
            }
            & names
        )
        assert (
            not {
                "claim_jobs",
                "manage_job_lease",
                "record_application_result",
                "reconcile_application",
            }
            & names
        )
        status = rpc("tools/call", {"name": "get_status", "arguments": {}})[
            "structuredContent"
        ]["service"]
        search = rpc(
            "tools/call",
            {
                "name": "search_jobs",
                "arguments": {"location": "CA", "posted_within_hours": 24, "limit": 3},
            },
        )["structuredContent"]
        listed = rpc("tools/call", {"name": "get_profiles", "arguments": {}})[
            "structuredContent"
        ]
        checked_profiles = 0
        for profile in listed["profiles"]:
            current = rpc(
                "tools/call",
                {"name": "get_profiles", "arguments": {"profile_id": profile["id"]}},
            )["structuredContent"]
            assert (
                current["id"] == profile["id"]
                and current["schema_version"] == listed["schema_version"]
            )
            assert "resumeBase64" not in current["profile"].get("resumeData", {})
            assert not re.search(
                r'"(?:password|passcode|access_token|refresh_token)"\s*:',
                json.dumps(current),
                re.I,
            )
            checked_profiles += 1
        # The write handler checks scope before interpreting a change. An empty
        # change cannot mutate a real application even on a misconfigured service.
        rejected = rpc(
            "tools/call",
            {
                "name": "change_application_record",
                "arguments": {
                    "change": {},
                    "idempotency_key": "readonly-smoke-" + secrets.token_hex(8),
                },
            },
        )
        assert rejected["isError"]
        assert "required scope" in json.dumps(rejected), (
            "Write rejection was not an authorization check"
        )
        result.update(
            {
                "oauth": True,
                "server_name": initialized["serverInfo"]["name"],
                "tools": len(tools),
                "source_count": len(status["sources"]),
                "all_sources_fresh": all(not s["stale"] for s in status["sources"]),
                "jobs": status["jobs"],
                "query_results": len(search["jobs"]),
                "readonly_scope_enforced": True,
                "profiles_read_without_attachments_or_credentials": checked_profiles,
            }
        )
    finally:
        revoked = client.post(
            "/revoke",
            data={
                "token": refresh,
                "client_id": client_id,
                "client_secret": "",
                "token_type_hint": "refresh_token",
            },
        )
        assert revoked.status_code == 200
        assert (
            client.post(
                "/mcp", headers={"Authorization": "Bearer " + access}
            ).status_code
            == 401
        )
        result["test_grant_revoked"] = True
        print("Temporary grant revoked", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--internal", action="store_true", help="Probe the service before DNS and TLS"
    )
    mode.add_argument(
        "--browser",
        action="store_true",
        help="Run authenticated read-only MCP checks with browser consent",
    )
    args = parser.parse_args()
    origin = os.environ.get("JOBS_ORIGIN", "https://jobs.siyidu.com").rstrip("/")
    base = "http://127.0.0.1:8796" if args.internal else origin
    if not args.internal and urlsplit(origin).scheme != "https":
        parser.error("Public smoke requires HTTPS")
    result = {
        "transport": "loopback HTTP" if args.internal else "public HTTPS",
        "oauth": "not exercised",
    }
    with httpx.Client(base_url=base, timeout=30, follow_redirects=False) as client:
        assert client.get("/healthz").json()["ok"]
        assert client.post("/mcp").status_code == 401
        meta = client.get("/.well-known/oauth-authorization-server").json()
        assert (
            meta["issuer"] == origin + "/"
            and "S256" in meta["code_challenge_methods_supported"]
        )
        assert (
            client.get("/.well-known/oauth-protected-resource/mcp").json()["resource"]
            == origin + "/mcp"
        )
        login = client.get("/login")
        assert (
            login.status_code == 200 and "google.accounts.id.renderButton" in login.text
        )
        result["google_login_configured"] = True
        if args.browser:
            check_mcp(client, origin, result)
    print(json.dumps(result))


if __name__ == "__main__":
    main()
