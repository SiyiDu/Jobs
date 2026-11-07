import pytest
from jobs_radar import decision_answers


@pytest.fixture
def model_only(monkeypatch):
    """Keep every field on the answer-model path; Decisions routing has its own tests."""
    monkeypatch.setattr(decision_answers, 'eligible', lambda field: False)
