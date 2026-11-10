"""Long offered choices must not reject an otherwise valid answer batch."""
import asyncio
import json

import pytest

from jobs_radar.answers import Answers
from jobs_radar.field_answers import fields_input
from test_answers import field, save, setup
from test_simple_answers import Client, answer

pytestmark = pytest.mark.usefixtures('model_only')


@pytest.mark.parametrize('length', [501, 742, 2000])
def test_long_option_labels_are_preserved_with_distinct_endings(length):
    prefix = 'x' * (length - 1)
    options = [{'value': 'a', 'label': prefix + 'A'},
               {'value': 'b', 'label': prefix + 'B'}]
    supplied = field(options=options)
    assert fields_input({'fields': [supplied]})['fields'][0]['options'] == options


def test_option_labels_still_have_a_bounded_contract():
    with pytest.raises(ValueError, match='Invalid option label'):
        fields_input({'fields': [field(options=[{'value': 'a', 'label': 'x' * 2001}])]})


def test_long_multiselect_does_not_prevent_other_fields_reaching_provider(tmp_path):
    a, profile = setup(tmp_path)
    profile = save(a, profile, employmentData={'eligibilityUS': True})
    options = [{'value': 'long', 'label': 'A detailed offered condition. ' * 26},
               {'value': 'none', 'label': 'None of the above'}]
    fields = [field('long', question='Which conditions apply?', type='select-multiple', options=options), field()]
    client = Client([answer('long', value=['none']), answer()])
    response = asyncio.run(Answers(a.store).generate(
        {**profile, 'answerProtocol': 3, 'fields': fields}, client))
    assert len(client.calls) == 1
    provider_fields = json.loads(client.calls[0]['input'])['fields']
    assert provider_fields[0]['options'] == options
    assert response['answers'][1]['kind'] == 'answer'
    assert response['answers'][1]['value'] == 'y'
    assert not any(row.get('interruptionReason') == 'ai_unavailable' for row in response['answers'])
