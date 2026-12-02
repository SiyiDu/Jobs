"""Profile REST handlers using the shared bounded/authenticated transport."""
from typing import Literal
from pydantic import Field
from .http_routes import RequestModel, json_response
from .async_work import run_read
from .profile_contract import VERSION
from .client_protocol import upgrade_required


class ProfileWrite(RequestModel):
    profile: dict
    expected_sync: str | None = None
    schema_version: int = Field(default=VERSION)


class ProfileDelete(RequestModel):
    expected_sync: str = Field(min_length=1)


class ProfileCreate(ProfileWrite):
    id: str | None = Field(default=None, min_length=32, max_length=36)
    tag: Literal['newgrad', 'internship'] | None = None
    default: bool = False


class ProfileMeta(RequestModel):
    # An omitted tag keeps the current one; null leaves the Profile untagged.
    tag: Literal['newgrad', 'internship'] | None = None
    default: Literal[True] | None = None


def register_profile_routes(api, profiles, authorize, *, prefix="/api/manage/profiles"):
    """The host supplies owner/origin authorization or the dedicated Profile grant."""
    @api.route(prefix, ["GET"], authorize, worker_for=lambda _: run_read)
    def listing(request, payload, principal):
        return profiles.list()

    @api.route(prefix, ["POST"], authorize, model=ProfileCreate, max_bytes=9 * 1024 * 1024)
    def create(request, payload, principal):
        if response := check_version(payload):
            return response
        if payload.default and not payload.tag:
            raise ValueError('请先给资料设标签')
        return profiles.save(payload.profile, profile_id=str(payload.id) if payload.id else None,
                             allow_create=True, create_only=True, tag=payload.tag, make_default=payload.default)

    # Registered before /{profile_id}, which would otherwise take this path.
    @api.route(prefix + "/tag-migration", ["GET"], authorize)
    def tag_migration(request, payload, principal):
        return profiles.tag_migration()

    @api.route(prefix + "/{profile_id}", ["GET"], authorize, worker_for=lambda _: run_read)
    def read(request, payload, principal):
        try:
            return profiles.get(request.path_params["profile_id"])
        except KeyError:
            return json_response({"error": "Profile not found"}, 404)

    @api.route(prefix + "/{profile_id}", ["PUT"], authorize, model=ProfileWrite, max_bytes=9 * 1024 * 1024)
    def update(request, payload, principal):
        if response := check_version(payload):
            return response
        try:
            return profiles.save(payload.profile, profile_id=request.path_params["profile_id"], expected_sync=payload.expected_sync)
        except KeyError:
            return json_response({"error": "Profile not found"}, 404)

    @api.route(prefix + "/{profile_id}/meta", ["PUT"], authorize, model=ProfileMeta, max_bytes=4096)
    def meta(request, payload, principal):
        from .profiles import UNSET
        try:
            return profiles.set_meta(request.path_params["profile_id"],
                                     tag=payload.tag if "tag" in payload.model_fields_set else UNSET,
                                     make_default=bool(payload.default))
        except KeyError:
            return json_response({"error": "Profile not found"}, 404)

    @api.route(prefix + "/{profile_id}", ["DELETE"], authorize, model=ProfileDelete, max_bytes=4096)
    def remove(request, payload, principal):
        try:
            return profiles.delete(request.path_params["profile_id"], expected_sync=payload.expected_sync)
        except KeyError:
            return json_response({"error": "Profile not found"}, 404)


def check_version(payload):
    if payload.schema_version != VERSION:
        return upgrade_required()
