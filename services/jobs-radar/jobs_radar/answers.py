"""Entry point for answer requests: a page of fields or one free-text prompt."""
import json
from .simple_answers import SimpleAnswers


class Answers:
    def __init__(self, store):
        self.store = store
        self.engine = SimpleAnswers(store)

    async def generate(self, payload, client=None):
        engine = self.engine
        try:
            context = json.loads(payload.get('additionalContext') or '')
        except (TypeError, ValueError):
            context = None
        manual_astra = isinstance(context, dict) and context.get('writingModel') == 'astra'
        if manual_astra and 'fields' in payload:
            raise ValueError('Astra requires an explicit single-question request')
        if isinstance(payload,dict) and 'fields' in payload: return await engine.generate(payload,client)
        prompt = payload.get('prompt')
        if not isinstance(prompt,str) or not 1 <= len(prompt) <= 8000: raise ValueError('题目为空或过长')
        if manual_astra:
            del context['writingModel']
            payload = {**payload, 'additionalContext': json.dumps(context, ensure_ascii=False)}
        # A free-text prompt has no review card: a stale saved answer is asked anew.
        response = await engine.generate({**payload,'answerProtocol':3,'fields':[{
            'fieldId':'text','question':prompt[:2000],'description':prompt[2000:],
            'type':'textarea','required':True,'options':[]}]},client,manual_astra=manual_astra)
        row = response['answers'][0]
        if row['kind'] == 'unknown': raise ValueError(row['reasonZh'] or row.get('reason') or '缺少作答所需的信息')
        return {'text':row['value'],'source':row['source'],'responseId':response['responseId'],'remaining':None,'model':response['model']}
