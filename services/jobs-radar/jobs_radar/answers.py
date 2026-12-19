"""Entry point for answer requests: a page of fields or one free-text prompt."""
from .simple_answers import SimpleAnswers


class Answers:
    def __init__(self, store):
        self.store = store
        self.engine = SimpleAnswers(store)

    async def generate(self, payload, client=None):
        engine = self.engine
        if isinstance(payload,dict) and 'fields' in payload: return await engine.generate(payload,client)
        prompt = payload.get('prompt')
        if not isinstance(prompt,str) or not 1 <= len(prompt) <= 8000: raise ValueError('题目为空或过长')
        # A free-text prompt has no review card: a stale saved answer is asked anew.
        response = await engine.generate({**payload,'answerProtocol':3,'fields':[{
            'fieldId':'text','question':prompt[:2000],'description':prompt[2000:],
            'type':'textarea','required':True,'options':[]}]},client)
        row = response['answers'][0]
        if row['kind'] == 'unknown': raise ValueError(row['reasonZh'] or row.get('reason') or '缺少作答所需的信息')
        return {'text':row['value'],'source':row['source'],'responseId':response['responseId'],'remaining':None,'model':response['model']}
