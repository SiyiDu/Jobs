"""Authenticated Profile and saved-answer tools."""
from typing import Any

from .profile_answers import ProfileAnswers


def register_profile_tools(server, store, require, read, write):
    profiles = ProfileAnswers(store)

    @server.tool(annotations=read)
    def get_profiles(profile_id: str | None = None) -> dict[str, Any]:
        """Read the same server Profile facts used by the extension, including applicationData with its sectioned notes and unsorted aiNotes.
        Omit profile_id for metadata; pass the current application's Profile id for facts, last_sync, saved_answers and answer_policy.
        Keep full-time/Newgrad and internship/Intern facts and resumes separate. Excludes credentials and attachment binaries."""
        require('jobs:read')
        return profiles.agent_read(profile_id)

    @server.tool(annotations=write)
    def record_profile_answers(profile_id: str, expected_revision: int, answers: list[dict[str, Any]],
            source_reference: str, job_url: str = '', country: str = '') -> dict[str, Any]:
        """Save only explicit owner answers, once, in the bound Profile's saved-answer store.
        Read get_profiles(profile_id).saved_answers first. Each answer has question, response,
        scope=global|company|job, and optional replaces=[existing answer keys] for explicit corrections.
        source_reference identifies the owner message. Preserve its scope; never save an AI guess as an owner fact.
        Partial replies save only answered questions. Global scope requires an explicitly reusable fact;
        company/job scopes require job_url. Exact retries are idempotent."""
        require('applications:write')
        return profiles.record(profile_id, expected_revision, answers, source_reference, job_url, country)

    @server.tool(annotations=write)
    def update_profile_facts(profile_id: str, expected_last_sync: str, changes: list[dict[str, Any]]) -> dict[str, Any]:
        """Apply explicit owner corrections to structured facts in this bound Profile.
        Read get_profiles(profile_id) first. changes=[{path:'applicationData.willingToRelocate',value:true}].
        Use only paths and values supported by the owner's statement; do not infer missing facts, widen a
        job/company-specific answer into a global fact, or edit another Profile. Preserve unknown fields.
        Attachments and Profile identity are not editable here. A version conflict requires rereading.
        For a question-specific answer with no matching structured fact, use record_profile_answers."""
        require('applications:write')
        return profiles.update_facts(profile_id, expected_last_sync, changes)
