import io
import subprocess
import tarfile

import pytest

from deploy_module import module


@pytest.mark.parametrize('paths, expected', [
    (['README.md', 'services/jobs-radar/deploy/RELEASE.md'], []),
    (['extensions/speedyapply-local/tests/bridge.mjs'], ['extension']),
    (['services/jobs-radar/web/src/App.tsx'], ['web']),
    (['services/jobs-radar/jobs_radar/database.py'], ['service']),
    (['services/jobs-radar/contracts/client-headers.js'], ['extension', 'service', 'web']),
    (['services/jobs-radar/jobs_radar/answer-policy.json'], ['extension', 'service', 'web']),
    (['services/jobs-radar/web/src/a.ts', 'extensions/speedyapply-local/src/a.js'], ['extension', 'web']),
    (['services/jobs-radar/config/brand.json'], ['extension', 'service', 'web']),
    (['services/jobs-radar/config/operation-policy.md'], ['service']),
    (['scripts/setup.mjs', 'package.json'], []),
    (['services/jobs-radar/deploy/vendor_dependency.mjs'], ['extension', 'service', 'web']),
    (['unknown'], ['extension', 'service', 'web']),
])
def test_changed_components(paths, expected):
    assert module('build_scope').components(paths) == expected


def package(names):
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode='w') as archive:
        for name in names:
            value = b'{"tests": {}}' if name == 'manifest.json' else b'{}'
            info = tarfile.TarInfo(name)
            info.size = len(value)
            if name == 'link':
                info.name, info.type, info.linkname = 'manifest.json', tarfile.SYMTYPE, 'source.tar'
            archive.addfile(info, io.BytesIO(value))
    stream.seek(0)
    return stream


def test_deployment_command_is_closed(tmp_path):
    gateway = module('deploy_gateway')
    for command in ['', 'bash', 'activate web main', 'rollback service ' + 'a'*40, 'verify web ' + 'a'*40 + ' x']:
        with pytest.raises(ValueError):
            gateway.request(command)
    for i, invalid in enumerate([['source.tar'], ['source.tar']*2, ['link'], ['../escape'], ['bundle/../x']]):
        with pytest.raises(ValueError):
            gateway.receive(package(invalid), tmp_path / str(i), 'service')


@pytest.mark.parametrize('component', ['web', 'service'])
def test_only_explicit_activation_of_verified_main_can_switch(component, monkeypatch):
    gateway = module('deploy_gateway')
    calls = []
    monkeypatch.setattr(subprocess, 'run', lambda args, **kw: calls.append(args))
    monkeypatch.setattr(subprocess, 'check_output', lambda *a, **kw: b'a'*40)
    files = gateway.WEB if component == 'web' else gateway.SERVICE
    with pytest.raises(ValueError, match='public main'):
        gateway.deploy('activate ' + component + ' ' + 'b'*40, package(files))
    assert len(calls) == 1
    gateway.deploy('verify ' + component + ' ' + 'a'*40, package(files))
    assert len(calls) == 3
    assert calls[-1][-3] == ('--verify-web' if component == 'web' else 'verify')
    gateway.deploy('activate ' + component + ' ' + 'a'*40, package(files))
    assert len(calls) == 6
    assert calls[-1][-3] == ('--release-web' if component == 'web' else 'release')
