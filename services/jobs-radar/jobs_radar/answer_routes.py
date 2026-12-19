"""Question recognition, optional translations and independent answer jobs."""
import asyncio

from .answers import Answers
from .async_work import WriteBehind, run_read
from .http_routes import json_response
from .web_inputs import AnswerJobRequest, QuestionTypeRequest


def register_answer_routes(api, store, management_access):
    answers = Answers(store)
    from .answer_jobs import AnswerJobs, AnswerQueueFull
    answer_jobs = AnswerJobs(store, answers)
    # Optional judgments share the SQLite writer, never the answer backlog.
    judgments = WriteBehind()
    # Which supported question each field asks, for the extension's own Profile
    # answers. Only employer questions travel; the judgment is shared by all Profiles.
    # The server switch selects single-round or two-round recognition per request.
    from . import question_tree, question_types
    from .luna_screening import ScreeningError

    def question_types_failed(error):
        if isinstance(error, ScreeningError):
            return json_response({'error': 'question_types_unavailable'}, 502)

    # A judgment remembered earlier is read. A new one waits on the provider
    # with its own workers and is remembered behind the reply.
    @api.route('/api/manage/question-types', ['POST'], management_access, QuestionTypeRequest, max_bytes=1024*1024,
               error_response=question_types_failed, worker_for=lambda _: run_read)
    async def management_question_types(request, payload, principal):
        from .answer_timing import replying
        fields = question_types.fields_input(payload.model_dump())
        types = await run_read(question_tree.known_active, store, fields)
        if types is None:
            types = await replying(judgments, question_tree.recognize_active, store, fields)
        return {'types': types}

    # Optional display text cannot occupy an answer slot or hold up a write.
    from . import question_translation
    from .web_inputs import ReviewTranslationRequest
    translation_slots = asyncio.Semaphore(4)
    translation_writes = WriteBehind()

    @api.route('/api/manage/answer/translations', ['POST'], management_access, ReviewTranslationRequest,
               max_bytes=16000, worker_for=lambda _: run_read)
    async def review_translations(request, payload, principal):
        job = await answer_jobs.status_async(payload.requestId)
        try:
            async with asyncio.timeout(16), translation_slots:
                return {'translations': await question_translation.for_review(store, job, payload, translation_writes)}
        except TimeoutError:
            return {'translations': {}}

    # Large native selects carry their complete offered choices, alongside the
    # bounded form context. The generic 120 KB limit rejects valid answer batches
    # before a task exists (and therefore before any model work can start).
    # Starting a task and asking for its state only read: they keep answering
    # while a writer holds the database.
    @api.route('/api/manage/answer/jobs', ['GET', 'POST'], management_access, AnswerJobRequest, max_bytes=2*1024*1024,
               worker_for=lambda _: run_read)
    async def management_answer_jobs(request, payload, principal):
        if request.method == 'GET':
            return await answer_jobs.status_async(request.query_params.get('id', ''))
        try:
            wait = 4 if request.headers.get('prefer') == 'wait=4' else 0
            on_demand = payload.answerProtocol == 4 and request.headers.get('x-jobs-translations') == 'on-demand'
            result = await answer_jobs.start_async(payload.model_dump(exclude_none=True), wait=wait, translate_on_review=on_demand)
            return json_response(result, 200 if wait and result['state'] != 'pending' else 202)
        except AnswerQueueFull as error:
            return json_response({'error':str(error), 'code':'answer_queue_full', 'retryable':True}, 503)
