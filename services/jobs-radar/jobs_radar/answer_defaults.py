"""Shared filling preferences, distinct from unknown personal facts."""
import json
from pathlib import Path
from .profile_contract import SCHEMA

POLICY = json.loads(Path(__file__).with_name('answer-policy.json').read_text())['rules']
FILLING_DEFAULTS = POLICY['fillingDefaults']
DEFAULT_DESCRIPTIONS = POLICY['defaultDescriptions']


def filling_defaults():
    return {key: value['description'] + ' Preferred order: ' + ' → '.join(value['preferred'])
            for key, value in FILLING_DEFAULTS.items()}


def default_categories(profile):
    enabled = profile.get('applicationData', {}).get('defaultAnswers', [])
    return {**filling_defaults(), **{k: DEFAULT_DESCRIPTIONS.get(k,v) for k,v in SCHEMA['x-defaultAnswers'].items() if k in enabled}}
