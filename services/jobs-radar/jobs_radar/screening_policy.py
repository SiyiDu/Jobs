"""Board and model instructions share the same screening policy."""
import json
from pathlib import Path

KINDS = {'newgrad', 'internship'}
RULES = json.loads(Path(__file__).with_name('screening-policy.json').read_text(encoding='utf-8'))
POLICY = RULES['version']
PROMPT = '\n'.join(f'{key}: {json.dumps(value, ensure_ascii=False)}' for key, value in RULES.items())

