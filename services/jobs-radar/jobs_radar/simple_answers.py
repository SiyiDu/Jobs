"""Saved answer, private cache, a confident decision or one model call, or an explicit unknown."""
import asyncio
import json
import re
import time
import uuid
from datetime import date, datetime, timezone
import httpx
from . import ai_answers, decision_answers, entry_answers
from .answer_timing import database, bookkeeping, request_state, add
from .answer_cache import AnswerCache, digest
from .answer_result import result
from .answer_transport import record_failure
from .field_answers import fields_input, _exact_date
from .luna_screening import MODEL, ScreeningError, api_key
from .answer_defaults import POLICY, academic_year
from .profile_text import render_profile
from .profiles import Profiles
from .saved_answers import SavedAnswers, request_context


class SimpleAnswers:
    def __init__(self, store):
        self.store = store
        with store.connect() as c:
            c.execute('CREATE TABLE IF NOT EXISTS answer_requests(id TEXT PRIMARY KEY,created REAL,state TEXT)')

    async def generate(self, payload, client=None):
        started = time.monotonic()
        if not isinstance(payload,dict) or 'profile' in payload or 'responseContext' in payload: raise ValueError('Use a bound server Profile reference')
        validated = fields_input(payload)
        fields = validated['fields']
        pid = Profiles.identifier(payload.get('profileId')); version = payload.get('profileVersion')
        profile = await database(lambda: Profiles(self.store).at_version(pid,version))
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
        memory = await database(SavedAnswers,self.store,pid,version,context)
        # A client that fills Profile entries itself gets entry answers and the
        # interface's full choice limit; its answers are cached apart.
        entry_mode = payload.get('entryAnswers') is True
        direct = (lambda f: decision_answers.within(f,decision_answers.ENTRY_MAX_OPTIONS)) if entry_mode else decision_answers.eligible
        cache = await database(AnswerCache,self.store,[pid,version,digest(POLICY),MODEL,ai_answers.PROMPT_VERSION,digest(ai_answers.INSTRUCTIONS),
            decision_answers.VERSION,decision_answers.THRESHOLD,digest(decision_answers.INSTRUCTIONS),context['country'],
            academic_year(date.fromisoformat(today)),
            *([entry_answers.VERSION,entry_answers.THRESHOLD,entry_answers.FORM_THRESHOLD,digest(entry_answers.GUIDANCE)] if entry_mode else [])])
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
        job['formContext']=validated['formContext']
        # Whole-page prose is model input, not stable job identity for the cache.
        readable = render_profile(profile,date.fromisoformat(today)); answers = {}; pending = []
        usage = {'fieldCount':len(fields),'cacheHits':0,'modelFields':0,'modelCalls':0}
        for field in fields:
            saved = memory.exact(field)
            if saved is not None:
                row = ai_answers.checked({'kind':'answer', **saved,
                    'questionZh':saved.get('questionZh') or '沿用适用范围内已保存的回答',
                    'answerZh':saved.get('answerZh') or '你上次确认的答案',
                    'reasonZh':'复用资料更新后你已确认、且适用于本次申请的回答'},
                    field,pid,version,{saved['value']} if isinstance(saved['value'],str) else set(),today)
                if row['kind'] == 'answer':
                    answers[field['fieldId']] = {**row,'source':'saved'}
                    continue
            cached = await database(cache.get,field,job,memory.fingerprint(field))
            if cached and not (cached.get('signingDate') and cached['value'] != today):
                answers[field['fieldId']] = {**cached,'binding':{'profileId':pid,'profileVersion':version,'field':field}}
                usage['cacheHits'] += 1
            else: pending.append(field)
        add('preparationMs',time.monotonic()-started)
        rid = str(uuid.uuid4()); failures = []
        async def run(active):
            if pending:
                if active: await bookkeeping(request_state,self.store,rid,'started',created=time.time())
                decided = [f for f in pending if direct(f)]
                modeled = [f for f in pending if not direct(f)]
                day = date.fromisoformat(today)
                shared = {'profile':readable,'pastAnswers':memory.candidates(),'job':context,
                          'formContext':validated['formContext'],'formDocument':validated['formDocument'],'today':today}
                if active: usage.update(modelCalls=bool(decided)+(0 if entry_mode else bool(modeled)),modelFields=len(pending))
                def unavailable(field, failure):
                    return result(field,pid,version,interruptionReason=failure,reasonZh={
                        'ai_unavailable':'AI 服务暂时不可用，当前填写已保留',
                        'answer_missing':'AI 没有返回这道题的有效回答，请重试'}[failure])
                async def model():
                    modeled = await entries()
                    if not modeled: return
                    failure = 'ai_unavailable'; generated = {}
                    if active and entry_mode: usage['modelCalls'] += 1
                    if active:
                        try:
                            shown = [entry_answers.with_search_note(f) for f in modeled]
                            body = await ai_answers.generate(active,MODEL,modeled,{**shared,'fields':shown})
                            generated = ai_answers.model_rows(body,modeled)
                            failure = 'answer_missing'
                        except (httpx.HTTPError,ValueError,KeyError,TypeError) as error:
                            failures.append(record_failure(error,rid,'simple'))
                    for field in modeled:
                        sources = readable + '\n'.join(r['answer'] for r in memory.candidates(field))
                        dates = set(re.findall(r'\b\d{4}-\d{2}-\d{2}\b',sources))
                        raw = generated.get(field['fieldId'])
                        answers[field['fieldId']] = ai_answers.checked(raw,field,pid,version,dates,today) if raw else unavailable(field,failure)
                async def entries():
                    """Typed fields that ask for a stored fact are answered here; the rest need written text."""
                    typed = [f for f in modeled if entry_answers.eligible(f)] if entry_mode and active else []
                    if not typed: return modeled
                    usage['modelCalls'] += 1
                    try:
                        rows, asked_form = await entry_answers.answer(active,typed,profile,shared,pid,version,day)
                        answers.update(rows); usage['modelCalls'] += asked_form
                    except ScreeningError as error:
                        failures.append(record_failure(error,rid,'entries'))
                        for field in typed: answers[field['fieldId']] = unavailable(field,'ai_unavailable')
                    return [f for f in modeled if f['fieldId'] not in answers]
                async def decide():
                    if not decided: return
                    rows = None
                    if active:
                        place = (lambda field: entry_answers.context(field,profile,day)) if entry_mode else None
                        try: rows = await decision_answers.decide(active,MODEL,decided,shared,place)
                        except ValueError as error: failures.append(record_failure(error,rid,'decisions'))
                    for field in decided:
                        answers[field['fieldId']] = (decision_answers.checked(rows.get(field['fieldId']),field,pid,version,reasons=entry_mode)
                                                     if rows is not None else unavailable(field,'ai_unavailable'))
                await asyncio.gather(model(),decide())
                for field in pending:
                    await bookkeeping(cache.put,field,job,answers[field['fieldId']],memory.fingerprint(field))
            for field in fields:
                if not await database(memory.current,field):
                    answers[field['fieldId']] = result(field,pid,version,interruptionReason='saved_answer_changed',
                        questionZh=answers[field['fieldId']].get('questionZh',''),reasonZh='这道题参考的已存回答刚刚改变，请重试此题')
            rows = [answers[f['fieldId']] for f in fields]
            await bookkeeping(request_state,self.store,rid,'needs_input' if any(r['kind']=='unknown' for r in rows) else 'answer')
            return {'answers':rows,'responseId':rid,'model':MODEL,'answerUsage':usage, **({'answerDiagnostics':failures} if failures else {})}
        try:
            if client is not None or not pending: return await run(client)
            try: key = api_key()
            except ValueError: return await run(None)
            async with httpx.AsyncClient(headers={'Authorization':'Bearer '+key},timeout=60) as active: return await run(active)
        except (asyncio.CancelledError,ValueError) as error:
            error.answer_usage = dict(usage)
            raise
