import os

from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.auth.settings import AuthSettings, ClientRegistrationOptions, RevocationOptions
from .mcp_transport import JobsMCPServer, ToolPermissionError
from mcp_types import ToolAnnotations
from starlette.responses import JSONResponse

from .async_work import worker
from .auth import OWNER, SCOPES, OwnerOAuth
from .operation_policy import instructions as operation_instructions


def require(scope):
    token = get_access_token()
    if not token or token.subject != OWNER or scope not in token.scopes:
        raise ToolPermissionError("Authenticated owner and required scope needed")
    if scope == 'applications:write':
        from .maintenance import paused
        if paused():
            raise ToolPermissionError('Release maintenance: writes are paused')


def create_server(store, origin=None):
    origin = (origin or os.environ.get("JOBS_ORIGIN", "https://jobs.siyidu.com")).rstrip("/")
    provider = OwnerOAuth(store, origin)
    server = JobsMCPServer("Jobs", instructions=operation_instructions(),
        origin=origin, auth_server_provider=provider,
        auth=AuthSettings(issuer_url=origin + '/', resource_server_url=origin + "/mcp", validate_token_resource=True,
                          required_scopes=["jobs:read"],
                          client_registration_options=ClientRegistrationOptions(enabled=True, valid_scopes=SCOPES, default_scopes=SCOPES),
                          revocation_options=RevocationOptions(enabled=True)))
    read = ToolAnnotations(read_only_hint=True, destructive_hint=False, idempotent_hint=True, open_world_hint=False)
    write = ToolAnnotations(read_only_hint=False, destructive_hint=False, idempotent_hint=True, open_world_hint=False)

    from .board import Board
    from .web import attach_web
    from .recruiting import Recruiting
    from .application_progress import ApplicationProgress
    board = Board(store)
    recruiting = Recruiting(store)
    application_progress = ApplicationProgress(store)
    attach_web(server, store, origin, board=board, recruiting=recruiting,
               application_progress=application_progress)

    from .application_tools import register_application_tools
    from .browser_tools import register_browser_tools
    from .job_tools import register_job_tools
    from .profile_tools import register_profile_tools

    register_application_tools(server, store, recruiting, application_progress, require, read, write)
    register_browser_tools(server, store, require, read, write)
    register_profile_tools(server, store, require, read, write)
    register_job_tools(server, store, recruiting, require, read, write)

    @server.custom_route("/consent", methods=["GET", "POST"])
    async def consent(request):
        return await provider.consent(request)

    @server.custom_route("/healthz", methods=["GET"])
    @worker
    def health(request):
        # Public liveness deliberately excludes private counts and application records.
        with store.connect(read_only=True) as c:
            c.execute("SELECT 1")
        return JSONResponse({"ok": True, "service": "jobs-radar", "version": "0.1.0"})

    return server
