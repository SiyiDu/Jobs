"""Owner application records and recruiting progress."""
from .application_records import ApplicationRecords
from .web_inputs import ApplicationRequest, ProgressRequest, ProgressReviewRequest


def register_application_routes(api, store, application_progress, management_access):
    records = ApplicationRecords(store)

    @api.route('/api/manage/applications', ['GET', 'POST'], management_access, ApplicationRequest)
    def management_applications(request, payload, principal):
        if request.method == 'GET':
            return records.list()
        return records.mutate([change.model_dump(exclude_none=True) for change in payload.changes], payload.idempotency_key)

    @api.route('/api/manage/progress', ['GET', 'POST'], management_access, ProgressRequest, max_bytes=8000)
    def management_progress(request, payload, principal):
        if request.method == 'GET':
            return application_progress.list(application_id=request.query_params.get('application_id'))
        return application_progress.update(**payload.model_dump(exclude_unset=True), source='web-owner')

    @api.route('/api/manage/progress-review', ['POST'], management_access, ProgressReviewRequest, max_bytes=2000)
    def management_progress_review(request, payload, principal):
        return application_progress.resolve_review(**payload.model_dump())
