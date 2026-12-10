"""Stored-data format identity, independent of retired migration implementations."""
APPLICATIONS = 'applications-v2'
PROFILE = 1
DIAGNOSTICS = 'diagnostics-v2-2026-09-26'
SUBMISSIONS = 'native-extension-submission-reporting-v1'
MANAGEMENT_HISTORY = 'zlib-sha256-v1'


def data_contract():
    from .application_storage import VERSION
    return {'applications': VERSION, 'profile': PROFILE, 'diagnostics': DIAGNOSTICS, 'management_history': MANAGEMENT_HISTORY}
