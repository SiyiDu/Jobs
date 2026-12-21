import pytest

from jobs_radar.release_status import verify
from jobs_radar.web_bundles import backend_fingerprint


def test_detects_old_server_even_if_health_passes(tmp_path):
    for name in ('pyproject.toml', 'requirements-lock.txt'):
        (tmp_path / name).touch()
    (tmp_path / 'jobs_radar').mkdir()
    status = {'backendFingerprint': backend_fingerprint(tmp_path), 'active': None}
    assert verify(status, tmp_path)['website'] == 'bundled'
    expected = status['backendFingerprint']
    assert verify(status, tmp_path, expected)['backendFingerprint'] == expected
    # Both the running process and its mount could still serve the old release.
    with pytest.raises(RuntimeError, match='intended release'):
        verify(status, tmp_path, '0' * 64)
    (tmp_path / 'jobs_radar/logic.py').write_text('value = 42')
    with pytest.raises(RuntimeError, match='differ'):
        verify(status, tmp_path)
