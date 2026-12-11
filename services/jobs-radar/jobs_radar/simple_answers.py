"""Saved answer, private cache, a confident decision or one model call, or an explicit unknown."""
import asyncio
import json
import re
import time
import uuid
from datetime import date, datetime, timezone
import httpx
import sqlite3
from . import answer_changes, ai_answers, decision_answers, question_translation, question_tree
from .answer_timing import database, bookkeeping, outside, add
from .answer_cache import AnswerCache, digest, form_evidence
from .answer_result import result
from .answer_transport import record_failure
from .field_answers import fields_input, _exact_date
from .luna_screening import MODEL, api_key
from .answer_defaults import POLICY, declarations
from .profile_text import render_profile
from .profiles import Profiles
from .saved_answers import SavedAnswers, request_context


DECLARATION_TYPES = {t['id']: t['rule']['serverDeclaration'] for t in question_tree.question_types.CATALOG['types']
                     if (t.get('rule') or {}).get('serverDeclaration')}


class SimpleAnswers:
    def __init__(self, store):
        """Built once: what answering reads is prepared here, so a batch only reads."""
        from . import answer_cache
        self.store = store
        self.profiles = Profiles(store)
        answer_cache.initialize(store); answer_changes.initialize(store); question_translation.initialize(store)

    async def generate(self, payload, client=None):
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
            question_tree.POLICY, question_tree.DETAIL_POLICY, question_tree.question_types.POLICY, decision_answers.VERSION,decision_answers.THRESHOLD,digest(decision_answers.INSTRUCTIONS),context['country'],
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
        async def chinese(active, decided, decision_rows):
            """A choice left for the person reads in Chinese. Only such a batch
            asks for a translation; other Decisions choices use remembered ones.
            A failed translation leaves the answers as they are."""
            asked = [f for f in pending if question_translation.translatable(f)
                     and answers[f['fieldId']]['kind'] == 'unknown' and not answers[f['fieldId']].get('interruptionReason')]
            ids = {f['fieldId'] for f in asked}
            shown = asked + [f for f in decided if f['fieldId'] not in ids]
            try:
                texts = (await question_translation.translate(active,self.store,shown) if asked and active
                         else await database(question_translation.remembered,self.store,shown))
            except (ValueError,sqlite3.Error) as error:
                record_failure(error,rid,'translation'); return
            for field in shown:
                text, row = texts.get(field['fieldId']), answers[field['fieldId']]
                if not text: continue
                row['questionZh'] = row.get('questionZh') or text['questionZh']
                row['optionsZh'] = question_translation.option_labels(field,text)
                lean = decision_answers.leaning(decision_rows.get(field['fieldId']),field)
                if row['kind'] == 'unknown' and lean and not row.get('interruptionReason'):
                    zh = dict(zip((o['value'] for o in field['options']),text['optionsZh']))[lean[0]['value']]
                    row['reasonZh'] = decision_answers.lean_reason(lean[0]['label'],lean[1],zh)
                if row['kind'] == 'answer' and row.get('source') == 'decision' and not row.get('answerZh'):
                    row['answerZh'] = dict(zip((o['value'] for o in field['options']),text['optionsZh'])).get(row['value'],'')
        async def run(active):
            fingerprints = await prepare(active)
            add('preparationMs',time.monotonic()-started)
            if pending:
                decided = [f for f in pending if decision_answers.eligible(f)]
                modeled = [f for f in pending if not decision_answers.eligible(f)]
                kinds = await database(question_tree.asked_types_active,self.store)
                shared = {'profile':readable,'pastAnswers':await database(memory.candidates,pending,kinds),'job':{**context, 'applicationHistory':job['applicationHistory']},
                          'formContext':validated['formContext'],'formDocument':validated['formDocument'],'today':today}
                if active: usage.update(modelCalls=bool(decided)+bool(modeled),modelFields=len(pending))
                def unavailable(field, failure):
                    return result(field,pid,version,interruptionReason=failure,reasonZh={
                        'ai_unavailable':'AI 服务暂时不可用，当前填写已保留',
                        'answer_missing':'AI 没有返回这道题的有效回答，请重试'}[failure])
                async def model():
                    if not modeled: return
                    failure = 'ai_unavailable'; generated = {}
                    if active:
                        try:
                            body = await ai_answers.generate(active,MODEL,modeled,{**shared,'fields':modeled})
                            generated = ai_answers.model_rows(body,modeled)
                            failure = 'answer_missing'
                        except (httpx.HTTPError,ValueError,KeyError,TypeError) as error:
                            failures.append(record_failure(error,rid,'simple'))
                    sources = readable + '\n'.join(r['answer'] for r in shared['pastAnswers'])
                    dates = set(re.findall(r'\b\d{4}-\d{2}-\d{2}\b',sources))
                    for field in modeled:
                        raw = generated.get(field['fieldId'])
                        answers[field['fieldId']] = ai_answers.checked(raw,field,pid,version,dates,today) if raw else unavailable(field,failure)
                decision_rows = {}
                async def decide():
                    if not decided: return
                    rows = None
                    if active:
                        try: rows = await decision_answers.decide(active,MODEL,decided,shared)
                        except ValueError as error: failures.append(record_failure(error,rid,'decisions'))
                    decision_rows.update(rows or {})
                    for field in decided:
                        answers[field['fieldId']] = (decision_answers.checked(rows.get(field['fieldId']),field,pid,version)
                                                     if rows is not None else unavailable(field,'ai_unavailable'))
                await asyncio.gather(model(),decide())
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
                await chinese(active,decided,decision_rows)
                await bookkeeping(cache.store_entries,[cache.entry(f,job,answers[f['fieldId']],fingerprints[f['fieldId']]) for f in pending])
            outdated = set(await database(memory.outdated,fields,exact,fingerprints))
            for field in fields:
                if field['fieldId'] in outdated:
                    answers[field['fieldId']] = result(field,pid,version,interruptionReason='saved_answer_changed',
                        questionZh=answers[field['fieldId']].get('questionZh',''),reasonZh='这道题参考的已存回答刚刚改变，请重试此题')
            rows = [answers[f['fieldId']] for f in fields]
            return {'answers':rows,'responseId':rid,'model':MODEL,'answerUsage':usage, **({'answerDiagnostics':failures} if failures else {})}
        try:
            if client is not None: return await run(client)
            try: key = api_key()
            except ValueError: return await run(None)
            async with httpx.AsyncClient(headers={'Authorization':'Bearer '+key},timeout=60) as active: return await run(active)
        except (asyncio.CancelledError,ValueError) as error:
            error.answer_usage = dict(usage)
            raise
