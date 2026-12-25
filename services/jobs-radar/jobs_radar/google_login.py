"""Single-owner Google Identity Services. Tokens are accepted only on the login origin."""

import hashlib
import html
import os
import re
import secrets
import time
from urllib.parse import parse_qs

import jwt
from starlette.responses import HTMLResponse, RedirectResponse

from .async_work import run_sync, worker

KEYS = jwt.PyJWKClient("https://www.googleapis.com/oauth2/v3/certs", timeout=6)
LIFETIME = 30 * 86400
MAX_LIFETIME = 180 * 86400
HEADERS = {"Cache-Control": "no-store", "Referrer-Policy": "strict-origin"}


def session_prefix():
    identity = os.getenv("JOBS_GOOGLE_OWNER", "").strip().lower()
    return (
        "gis:" + hashlib.sha256(identity.encode()).hexdigest() + ":" if identity else ""
    )


def owner(token, nonce, client, identity):
    key = KEYS.get_signing_key_from_jwt(token).key
    claims = jwt.decode(
        token,
        key,
        algorithms=["RS256"],
        audience=client,
        issuer=["https://accounts.google.com", "accounts.google.com"],
        options={"require": ["exp", "iat", "sub", "nonce"]},
    )
    if (
        not nonce
        or claims["nonce"] != nonce
        or claims.get("azp", client) != client
        or claims["iat"] < time.time() - 600
        or not claims["sub"]
    ):
        return False
    # Only an explicit, Google-controlled Gmail address can bootstrap a subject.
    if identity.endswith("@gmail.com"):
        return (
            claims.get("email_verified") is True
            and claims.get("email", "").lower() == identity
        )
    return claims["sub"] == identity


def cookie(response, name, value, origin, lifetime):
    response.set_cookie(
        name,
        value,
        max_age=lifetime,
        httponly=True,
        secure=origin.startswith("https:"),
        samesite="lax",
        path="/",
    )


def register_login(server, access, session_cookie):
    origin = access.origin
    client = os.getenv("JOBS_GOOGLE_CLIENT_ID", "").strip()
    identity = os.getenv("JOBS_GOOGLE_OWNER", "").strip().lower()
    enabled = re.fullmatch(
        r"[A-Za-z0-9_-]+\.apps\.googleusercontent\.com", client
    ) and re.fullmatch(r"(?:[0-9]{5,64}|[a-z0-9.]+@gmail\.com)", identity)

    if os.getenv("JOBS_REQUIRE_OWNER_LOGIN") == "1":
        if not enabled:
            raise RuntimeError("Configure Google owner login before activation")

    def error(reason, status=403):
        return HTMLResponse(
            f'<meta charset="utf-8"><p>{reason}</p><a href="/login">重新登录</a>',
            status,
            headers={
                **HEADERS,
                "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
            },
        )

    @server.custom_route("/login", methods=["GET"])
    @worker
    def login(request):
        if not enabled:
            return error("管理员尚未配置 Google 登录。", 503)
        rid = request.query_params.get("request", "")
        if rid and not re.fullmatch(r"[0-9a-f-]{36}", rid):
            return error("授权请求无效。")
        challenge = secrets.token_urlsafe(32)
        nonce = hashlib.sha256(challenge.encode()).hexdigest()
        now = time.time()
        with access.store.connect(True) as c:
            c.execute("DELETE FROM web_sessions WHERE expires<=?", (now,))
            if not access.allow_new_session(request, c, now):
                return error("登录尝试过多，请稍后再试。", 429)
            c.execute(
                "INSERT INTO web_sessions VALUES(?,?,?,?,0)",
                (nonce, "google:" + nonce + ":" + rid, now, now + 600),
            )
        script = secrets.token_urlsafe(24)
        csp = (
            f"default-src 'none'; script-src 'nonce-{script}' https://accounts.google.com/gsi/client; "
            "connect-src https://accounts.google.com/gsi/; frame-src https://accounts.google.com/gsi/; "
            "style-src 'unsafe-inline' https://accounts.google.com/gsi/style; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
        )
        page = f"""<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
        <title>登录 Jobs</title><style>body{{font:16px system-ui;max-width:340px;margin:14vh auto;padding:24px}}
        p{{color:#606674}}h1{{font-size:26px}}</style><h1>登录 Jobs</h1><p>请使用已绑定的 Google 账号。</p>
        <form method="post" action="/login/google"><input type="hidden" name="credential"></form>
        <div id="google">正在连接 Google…</div>
        <script src="https://accounts.google.com/gsi/client"></script><script nonce="{script}">
        const target=document.getElementById("google");
        target.textContent="无法连接 Google，请检查网络后重试。";
        google.accounts.id.initialize({{client_id:"{html.escape(client)}",nonce:"{nonce}",
          callback:({{credential}})=>{{document.forms[0].elements.credential.value=credential;document.forms[0].submit()}}}});
        target.textContent="";
        google.accounts.id.renderButton(target,{{type:"standard",size:"large",width:300}});
        </script></html>"""
        result = HTMLResponse(
            page,
            headers={
                **HEADERS,
                "Content-Security-Policy": csp,
                "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
            },
        )
        cookie(result, "jobs_google", challenge, origin, 600)
        return result

    @server.custom_route("/login/google", methods=["POST"])
    async def complete(request):
        challenge = request.cookies.get("jobs_google", "")
        if (
            not enabled
            or not challenge
            or request.headers.get("origin") != origin
            or request.headers.get("content-type", "").split(";")[0]
            != "application/x-www-form-urlencoded"
        ):
            return error("请在发起登录的浏览器中重试。")
        body = bytearray()
        async for part in request.stream():
            if len(body) + len(part) > 16384:
                return error("请求过大。", 413)
            body.extend(part)
        try:
            values = parse_qs(body.decode(), max_num_fields=1, strict_parsing=True)
            token = values["credential"][0]
        except (ValueError, KeyError):
            return error("登录请求无效。", 400)
        return await run_sync(
            finish, request, hashlib.sha256(challenge.encode()).hexdigest(), token
        )

    def finish(request, nonce, token):
        with access.store.connect(True) as c:
            pending = c.execute(
                "DELETE FROM web_sessions WHERE hash=? AND approved=0 AND expires>? AND request_id LIKE 'google:%' RETURNING request_id",
                (nonce, time.time()),
            ).fetchone()
        if not pending:
            return error("登录请求已过期。")
        try:
            if not owner(token, nonce, client, identity):
                return error("该 Google 账号无权访问 Jobs。")
        except (jwt.PyJWTError, ValueError, TypeError, AttributeError, OSError):
            return error("无法验证 Google 登录，请重试。")
        now = time.time()
        session = secrets.token_urlsafe(40)
        with access.store.connect(True) as c:
            c.execute(
                "DELETE FROM web_sessions WHERE hash=?",
                (
                    hashlib.sha256(
                        request.cookies.get(session_cookie, "").encode()
                    ).hexdigest(),
                ),
            )
            c.execute(
                "INSERT INTO web_sessions VALUES(?,?,?,?,1)",
                (
                    hashlib.sha256(session.encode()).hexdigest(),
                    session_prefix() + secrets.token_hex(12),
                    now,
                    now + LIFETIME,
                ),
            )
            c.execute(
                "INSERT INTO audit(event,actor,created,payload) VALUES('web_login','google',?,'{}')",
                (now,),
            )
        rid = pending[0].split(":", 2)[2]
        response = RedirectResponse(
            "/consent?request=" + rid if rid else "/", 303, headers=HEADERS
        )
        response.delete_cookie("jobs_google")
        cookie(response, session_cookie, session, origin, LIFETIME)
        return response
