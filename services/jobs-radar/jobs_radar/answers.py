"""Entry point for answer requests: a page of fields or one free-text prompt."""
from .answer_timing import database
from .simple_answers import SimpleAnswers


class Answers:
    def __init__(self, store):
        self.store = store

    async def generate(self, payload, client=None):
        engine = await database(SimpleAnswers, self.store)
        if isinstance(payload,dict) and 'rows' in payload:
            from . import block_plans
            return await block_plans.generate(self.store,payload,client)
        if isinstance(payload,dict) and 'fields' in payload: return await engine.generate(payload,client)
        prompt = payload.get('prompt')
        if not isinstance(prompt,str) or not 1 <= len(prompt) <= 8000: raise ValueError('题目为空或过长')
        response = await engine.generate({**payload,'fields':[{
            'fieldId':'text','question':prompt[:2000],'description':prompt[2000:],
            'type':'textarea','required':True,'options':[]}]},client)
        row = response['answers'][0]
        if row['kind'] == 'unknown': raise ValueError(row['reasonZh'])
        return {'text':row['value'],'source':row['source'],'responseId':response['responseId'],'remaining':None,'model':response['model']}
