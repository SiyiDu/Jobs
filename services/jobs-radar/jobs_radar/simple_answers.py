"""Saved answer, private cache, a decision, factual answer or writing request, or an explicit unknown."""
import asyncio
import json
import re
import sqlite3
import time
import uuid
from datetime import date, datetime, timezone
import httpx
from . import answer_changes, ai_answers, decision_answers, question_translation, question_tree
from .answer_timing import database, bookkeeping, outside, add
from .answer_cache import AnswerCache, digest, form_evidence
from .answer_result import result
from .answer_transport import record_failure
from .field_answers import fields_input, _exact_date
from .form_context import page_view
from .luna_provider import MODEL, api_key
from .answer_defaults import POLICY, declarations
from .profile_text import render_profile
from .profiles import Profiles
from .saved_answers import SavedAnswers, request_context
from .writing_context import complexity


DECLARATION_TYPES = {t['id']: t['rule']['serverDeclaration'] for t in question_tree.question_types.CATALOG['types']
                     if (t.get('rule') or {}).get('serverDeclaration')}


class SimpleAnswers:
    def __init__(self, store):
        """Built once: what answering reads is prepared here, so a batch only reads."""
        from . import answer_cache
        self.store = store
        self.profiles = Profiles(store)
        if not store.ready:
            answer_cache.initialize(store)
            answer_changes.initialize(store)
            question_translation.initialize(store)

    async def generate(self, payload, client=None, *, manual_astra=False):
        started = time.monotonic()
        if not isinstance(payload,dict) or 'profile' in payload or 'responseContext' in payload: raise ValueError('Use a bound server Profile reference')
        validated = fields_input(payload)
        fields = validated['fields']
        pid = Profiles.identifier(payload.get('profileId')); version = payload.get('profileVersion')
        profile = await database(self.profiles.at_version,pid,version)
        # Renames, attachments and Profile tags never change what an answer depends on.
        answer_version = await database(self.profiles.answer_version,pid,version,profile)
        # Protocol 4 clients review a stale exact answer; protocol 3 clients ask anew.
        confirm_stale = payload.get('answerProtocol') == 4
        context = request_context(payload)
        for key, limit in [('additionalContext',6000),('jobTitle',500),('jobDescription',18000)]:
            value = payload.get(key,'')
            if not isinstance(value,str) or len(value)>limit: raise ValueError('题目上下文过长')
            context[key] = value
        today = datetime.now(timezone.utc).date().isoformat()
        try:
            local = json.loads(context['additionalContext'])
            supplied = local.get('currentLocalDate')
            if _exact_date(supplied): today = supplied
        except (ValueError,TypeError,AttributeError): pass
        memory = await database(SavedAnswers,self.store,pid,version,context,answer_version['since'])
        cache = AnswerCache(self.store,[pid,answer_version['digest'],digest(POLICY),MODEL,ai_answers.PROMPT_VERSION,digest(ai_answers.INSTRUCTIONS),
            ai_answers.WRITING_VERSION,ai_answers.WRITERS,ai_answers.WRITING_EFFORT,manual_astra,digest(ai_answers.WRITING_INSTRUCTIONS),
            question_tree.POLICY, question_tree.DETAIL_POLICY, question_tree.question_types.POLICY, decision_answers.VERSION,
            decision_answers.THRESHOLD, digest(decision_answers.INSTRUCTIONS), digest(decision_answers.MATCH_INSTRUCTIONS), context['country'],
            today, form_evidence(validated['formDocument'], validated['formContext'])])
        job = {k:context[k] for k in ('jobKey','companyKey','jobTitle','jobDescription')}
        from .answer_application_history import read as application_history
        job['applicationHistory'] = await database(application_history,self.store,context)
        # Context can include useful public scope, but ephemeral dates must not age every answer.
        try:
            stable_context=json.loads(context['additionalContext'])
            if isinstance(stable_context,dict):
                stable_context={k:v for k,v in stable_context.items() if k not in {'currentLocalDate','timeZone','dateAnswerFormat'}}
        except (ValueError,TypeError): stable_context=context['additionalContext']
        job['additionalContext']=stable_context
        readable = render_profile(profile,date.fromisoformat(today)); answers = {}; pending = []
        usage = {'fieldCount':len(fields),'cacheHits':0,'modelFields':0,'modelCalls':0}
        exact = await database(memory.matches, fields)
        differences = (await database(answer_changes.differences, self.profiles, pid, version, profile, exact)
                       if confirm_stale and any(a and a['stale'] for a in exact.values()) else {})
        rid = str(uuid.uuid4()); failures = []
        async def prepare(active):
            changed = await answer_changes.relevant(active, self.store, fields, differences, rid, failures)
            unsaved = []
            for field in fields:
                fid = field['fieldId']
                saved = exact[fid]
                review = changed.get(fid) if saved and saved['stale'] else []
                if differences.get(fid) and review is None:
                    answers[fid] = result(field,pid,version,interruptionReason='ai_unavailable',
                        reasonZh='暂时无法判断变动的资料是否影响这道题，请重试')
                    continue
                if saved is not None and review is not None and (not review or confirm_stale):
                    row = ai_answers.checked({'kind':'answer', **saved,
                        'questionZh':saved.get('questionZh') or '',
                        'answerZh':saved.get('answerZh') or next((o['label'] for o in field['options'] if o['value'] == saved['value']), str(saved['value'])),
                        'reasonZh':'上次确认后，这些资料有变动：' + '、'.join(review[:8]) + ('等' if len(review) > 8 else '') + '。请核对原来的答案是否仍然适用。' if review
                            else '沿用你已确认且适用于本次申请的回答'},
                        field,pid,version,{saved['value']} if isinstance(saved['value'],str) else set(),today, saved=True)
                    if row['kind'] == 'answer':
                        # Keep the confirmed value. Only a relevant change opens its confirmation.
                        answers[field['fieldId']] = {**row,'source':'saved',**({'needsConfirmation':True,
                            **({'savedKey':saved['savedKey']} if 'savedKey' in saved else {})} if review else {})}
                        continue
                unsaved.append(field)
            fingerprints = await database(memory.fingerprints, exact) if unsaved else {}
            found = await database(cache.lookup,[(f,job,fingerprints[f['fieldId']]) for f in unsaved]) if unsaved else {}
            for field in unsaved:
                cached = found.get(field['fieldId'])
                if cached and not (cached.get('signingDate') and cached['value'] != today):
                    answers[field['fieldId']] = {**cached,'binding':{'profileId':pid,'profileVersion':version,'field':field}}
                    usage['cacheHits'] += 1
                else: pending.append(field)
            return fingerprints
        async def run(active):
            decision_rows = {}
            fingerprints = await prepare(active)
            add('preparationMs',time.monotonic()-started)
            if pending:
                decided = [f for f in pending if decision_answers.eligible(f)]
                matches = [f for f in decided if 'matchValue' in f]
                questions = [f for f in decided if 'matchValue' not in f]
                remaining = [f for f in pending if not decision_answers.eligible(f) and not f.get('documentDraft')]
                mapped = [f for f in remaining if 'matchValue' in f]
                modeled = [f for f in remaining if 'matchValue' not in f]
                kinds = await database(question_tree.asked_types_active,self.store)
                # Ordered from what an application keeps to what a page changes: the Profile,
                # then the job, then this page.
                shared = {'profile':readable,'job':{**context, 'applicationHistory':job['applicationHistory']},
                          'pastAnswers':await database(memory.candidates,pending,kinds),
                          'formContext':validated['formContext'],'formDocument':validated['formDocument'],'today':today}
                # The writer narrows the full page record itself; the answer models read the page once.
                reading = {**{key:shared[key] for key in ('profile','job','pastAnswers')},
                           **page_view(validated['formDocument'],validated['formContext']),'today':today}
                if active: usage.update(modelCalls=bool(matches)+bool(questions)+bool(modeled)+bool(mapped),modelFields=len(pending))
                def unavailable(field, failure):
                    return result(field,pid,version,interruptionReason=failure,reasonZh={
                        'ai_unavailable':'AI 服务暂时不可用，当前填写已保留',
                        'answer_missing':'AI 没有返回这道题的有效回答，请重试'}[failure])
                async def model(batch, matching=False):
                    generated = {}
                    failure = 'ai_unavailable'
                    if active and batch:
                        try:
                            body = await ai_answers.generate(active, MODEL, batch, {} if matching else {**reading, 'fields': batch})
                            generated = ai_answers.model_rows(body, batch)
                            failure = 'answer_missing'
                        except (httpx.HTTPError, ValueError, KeyError, TypeError) as error:
                            failures.append(record_failure(error, rid, 'simple'))
                    # Document requests are explicit. For ordinary text controls Luna already
                    # distinguishes literal values from prose, including single-line questions.
                    writing = [] if matching else [f for f in pending if f.get('documentDraft') or (
                        f['type'] in {'text', 'textarea'} and not f['options']
                        and generated.get(f['fieldId'], {}).get('kind') == 'draft')]
                    sources = readable + '\n'.join(r['answer'] for r in shared['pastAnswers'])
                    dates = set(re.findall(r'\b\d{4}-\d{2}-\d{2}\b', sources))
                    def accept(fields, rows, missing):
                        for field in fields:
                            fid = field['fieldId']
                            raw = rows.get(fid)
                            answers[fid] = (ai_answers.checked(raw, field, pid, version, dates, today, sources=sources)
                                            if raw else unavailable(field, missing))
                    writing_ids = {f['fieldId'] for f in writing}
                    accept([f for f in batch if f['fieldId'] not in writing_ids], generated, failure)
                    routes = {}
                    for field in writing:
                        route = 'astra' if manual_astra else complexity(field, shared['formDocument'])
                        routes.setdefault(route, []).append(field)

                    async def write(route, batch):
                        drafts = {}
                        failure = 'ai_unavailable'
                        if active:
                            usage['modelCalls'] += 1
                            try:
                                async with asyncio.timeout(max(0, 110 - (time.monotonic() - started))):
                                    relevant = await database(memory.candidates, batch, kinds)
                                    drafts = await ai_answers.write_drafts(active, batch, {**shared, 'pastAnswers': relevant}, route)
                                failure = 'answer_missing'
                            except (TimeoutError, httpx.HTTPError, ValueError, KeyError, TypeError) as error:
                                failures.append(record_failure(error, rid, 'writing'))
                        accept(batch, drafts, failure)
                        for field in batch:
                            fid = field['fieldId']
                            answers[fid]['model'] = ai_answers.WRITERS[route]
                            if answers[fid]['kind'] == 'draft' and drafts[fid].get('sourceUrls'):
                                answers[fid]['sourceUrls'] = drafts[fid]['sourceUrls']

                    await asyncio.gather(*(write(route, batch) for route, batch in routes.items()))
                async def decide(batch, data):
                    if not batch: return
                    rows = None
                    if active:
                        try: rows = await decision_answers.decide(active,MODEL,batch,data)
                        except ValueError as error: failures.append(record_failure(error,rid,'decisions'))
                    decision_rows.update(rows or {})
                    for field in batch:
                        answers[field['fieldId']] = (decision_answers.checked(rows.get(field['fieldId']),field,pid,version)
                                                     if rows is not None else unavailable(field,'ai_unavailable'))
                await asyncio.gather(model(modeled), model(mapped, True), decide(questions, reading), decide(matches, {'today': today}))
                # A tentative match may need to compare longer option wording.
                # The second matcher receives only the fixed fact and options.
                tentative = [f for f in matches if decision_answers.leaning(decision_rows.get(f['fieldId']), f)]
                if tentative:
                    previous = {f['fieldId']: answers[f['fieldId']] for f in tentative}
                    if active: usage['modelCalls'] += 1
                    await model(tentative, True)
                    for fid, first in previous.items():
                        if answers[fid]['kind'] == 'answer':
                            decision_rows.pop(fid, None)
                        else:
                            answers[fid] = first
                # A standing preference can settle an uncertain checkbox only when
                # the shared classifier identifies what the statement actually covers.
                uncertain = [f for f in decided if f['type'] in {'checkbox', 'custom-checkbox'}
                             and answers[f['fieldId']]['kind'] == 'unknown'
                             and not answers[f['fieldId']].get('interruptionReason')]
                enabled = declarations(profile)
                if uncertain and any(key in enabled for key in DECLARATION_TYPES.values()):
                    try:
                        # Judgments remembered earlier are read; a new one is asked of the provider.
                        recognized = await database(question_tree.known_active, self.store, uncertain)
                        if recognized is None:
                            recognized = await outside(question_tree.recognize_active, self.store, uncertain)
                    except (ValueError, httpx.HTTPError, sqlite3.Error):
                        recognized = {}
                    for f in uncertain:
                        if DECLARATION_TYPES.get(recognized.get(f['fieldId'], {}).get('type')) in enabled:
                            answers[f['fieldId']] = result(f, pid, version, 'answer', True, source='profile',
                                answerZh='同意', reasonZh='已按当前资料中的申请条款偏好作答', jobSpecific=True)
                await bookkeeping(cache.store_entries,[cache.entry(f,job,answers[f['fieldId']],fingerprints[f['fieldId']]) for f in pending])
            outdated = set(await database(memory.outdated,fields,exact,fingerprints))
            for field in fields:
                if field['fieldId'] in outdated:
                    answers[field['fieldId']] = result(field,pid,version,interruptionReason='saved_answer_changed',
                        questionZh=answers[field['fieldId']].get('questionZh',''),reasonZh='这道题参考的已存回答刚刚改变，请重试此题')
            # The review asks for display text only when it becomes visible.
            # Never put a request-specific reference in the answer cache.
            if job_id := payload.get('translationJob'):
                for field in fields:
                    fid = field['fieldId']
                    row = answers[fid]
                    if row.get('optionsZh') or row.get('questionZh'):
                        continue
                    row['translationJob'] = job_id
                    lean = decision_answers.leaning(decision_rows.get(fid), field)
                    if lean:
                        row['translationHint'] = [field['options'].index(lean[0]), lean[1]]
            rows = [answers[f['fieldId']] for f in fields]
            models = {row.get('model', MODEL) for row in rows}
            model = next(iter(models)) if len(models) == 1 else MODEL
            return {'answers':rows,'responseId':rid,'model':model,'answerUsage':usage, **({'answerDiagnostics':failures} if failures else {})}
        try:
            if client is not None: return await run(client)
            try: key = api_key()
            except ValueError: return await run(None)
            async with httpx.AsyncClient(headers={'Authorization':'Bearer '+key},timeout=60) as active: return await run(active)
        except (asyncio.CancelledError,ValueError) as error:
            error.answer_usage = dict(usage)
            raise
