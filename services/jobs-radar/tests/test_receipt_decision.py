from jobs_radar import receipt_decision
from test_job_titles import title_client as title_client


def test_receipt_decision_is_authenticated_bounded_and_conservative(title_client, monkeypatch):
    _, client, _, _, headers, _ = title_client
    path = '/api/extension/receipt-decision'
    body = {'notice': 'Application Received!'}
    assert client.post(path, headers={'X-Jobs-Protocol': '2'}, json=body).status_code == 401
    for bad in ({**body, 'url': 'private'}, {'notice': 'a' * 601}):
        assert client.post(path, headers=headers, json=bad).status_code == 400
    monkeypatch.setattr(receipt_decision, 'api_key', lambda: 'fixture')
    answers = iter([None, ('prior', 1), ('incomplete', 1), ('unknown', 1),
                    ('received', .97), ('received', .99)])

    def ask(_, guidance, notice, questions):
        assert notice == body['notice'] and questions == [receipt_decision.QUESTION]
        return [next(answers)]

    monkeypatch.setattr(receipt_decision.decisions, 'ask', ask)
    for confirmed in [False] * 5 + [True]:
        response = client.post(path, headers=headers, json=body)
        assert response.json() == {'confirmed': confirmed}
