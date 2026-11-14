"""答过的题: the owner reads, rescopes, edits and deletes saved person answers.

Writes go through Management with the document revision, so history is kept and
the extension picks the change up through its ordinary document sync."""
from typing import Literal
from .http_routes import RequestModel, json_response
from .profile_answers import ProfileAnswers, SavedAnswerRejected


class SavedAnswerEdit(RequestModel):
    expected_revision: int
    response: str | None = None
    scope: Literal['job', 'company', 'global'] | None = None


class SavedAnswerDelete(RequestModel):
    expected_revision: int


def rejected(error):
    if isinstance(error, SavedAnswerRejected):
        return json_response({'error': str(error)}, 400)
    if isinstance(error, KeyError):
        missing = '找不到这份资料' if error.args and error.args[0] == 'Profile not found' else '找不到这道题，请刷新后再试'
        return json_response({'error': missing}, 404)


def register_saved_answer_routes(api, store, authorize, *, prefix='/api/manage/profiles'):
    answers = ProfileAnswers(store)

    @api.route(prefix + '/{profile_id}/saved-answers', ['GET'], authorize, error_response=rejected)
    def listing(request, payload, principal):
        return answers.listing(request.path_params['profile_id'])

    # Keys embed the question and job key; the client percent-encodes them.
    @api.route(prefix + '/{profile_id}/saved-answers/{key:path}', ['PATCH'], authorize, SavedAnswerEdit,
               max_bytes=64 * 1024, error_response=rejected)
    def edit(request, payload, principal):
        return answers.edit(request.path_params['profile_id'], request.path_params['key'], payload.expected_revision,
                            response=payload.response, scope=payload.scope)

    @api.route(prefix + '/{profile_id}/saved-answers/{key:path}', ['DELETE'], authorize, SavedAnswerDelete,
               max_bytes=4096, error_response=rejected)
    def remove(request, payload, principal):
        return answers.delete(request.path_params['profile_id'], request.path_params['key'], payload.expected_revision)
