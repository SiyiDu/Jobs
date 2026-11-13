"""Doctoral-only eligibility from the sources' degrees lists, shared by sync,
model and review validation. Titles are judged by initial screening."""
import re


def doctoral_label(value):
    """Whether one degrees-list label names a doctorate."""
    return isinstance(value, str) and re.sub(r'[^a-z]', '', value.casefold()) in {
        'phd', 'doctorate', 'doctoral', 'doctorofphilosophy'}


def restriction(sources):
    """Return (source, degree label) when the sources' degrees lists name only
    doctorates, or None. Any listed non-doctoral degree wins; a source without a
    degrees list is unknown, not a conflicting eligibility statement."""
    for source in sources:
        degrees = source.get('degrees') or []
        if not isinstance(degrees, list) or any(not doctoral_label(d) for d in degrees):
            return None
    for source in sources:
        degrees = source.get('degrees') or []
        if degrees:
            return source, degrees[0]
    return None
