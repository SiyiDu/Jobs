"""Readable Profile facts and notes, with answering settings and enabled defaults rendered as declarations."""
import re
from .profile_contract import project_answer_profile
from .answer_defaults import (filling_defaults, DEFAULT_DESCRIPTIONS, NOTE_SECTIONS, SETTING_KEYS, answering_settings,
                              declarations, note_sections)
from .history_dates import history_form_dates

DECLARATIONS = DEFAULT_DESCRIPTIONS
ENUM_TEXT = {
    'posted_range': 'Within the posted salary range', 'negotiable': 'Negotiable',
    'custom': 'Use the specified amount and currency', 'hourly': 'Per hour',
    'annual_base': 'Annual base salary', 'annual_total': 'Annual total compensation',
    'cis_heterosexual': 'Cisgender and heterosexual', 'undisclosed': 'Prefer not to disclose',
    'Green card': 'US lawful permanent resident (green card)',
    'fifth_year': 'Fifth year or later', 'guard_reserve': 'Member of the National Guard or Reserve',
}
# Values whose meaning depends on their field.
FIELD_TEXT = {
    'classStanding': {'freshman': 'First year (freshman)', 'sophomore': 'Second year (sophomore)',
                      'junior': 'Third year (junior)', 'senior': 'Fourth year (senior)',
                      'fifth_year': 'Fifth year or later', 'masters': "Master's student", 'doctoral': 'Doctoral student'},
    'militaryService': {'never': 'Never served in the military', 'active': 'Currently serving on active duty',
                        'guard_reserve': 'Member of the National Guard or Reserve',
                        'veteran': 'Veteran, separated from military service'},
}
LABELS = {'atLeast18': 'At least 18 years old', 'nativeName': 'Native-language name',
          'classStanding': 'Current year in program'}


def render_profile(profile, today=None):
    data = project_answer_profile(profile, partial=False)
    application = data.get('applicationData', {})
    # Declarations and notes are rendered in their own blocks below, not as raw field values.
    declared, notes = declarations(data), note_sections(data)
    for key in ('defaultAnswers', 'notes', 'aiNotes', *SETTING_KEYS): application.pop(key, None)
    lines = []
    def visit(value, path, key=None):
        if value is None or value == '' or value == [] or value == {}: return
        if isinstance(value, dict):
            for name, child in value.items():
                visit(child, [*path, LABELS.get(name) or re.sub(r'(?<=[a-z])(?=[A-Z])', ' ', name)], name)
        elif isinstance(value, list):
            for index, child in enumerate(value): visit(child, [*path, str(index + 1)], key)
        else:
            text = ('Yes' if value is True else 'No' if value is False else
                    FIELD_TEXT.get(key, {}).get(str(value)) or ENUM_TEXT.get(str(value), str(value)))
            lines.append(' / '.join(path) + ': ' + text)
    visit(data, [])
    for section, text in notes.items(): lines.extend(['', NOTE_SECTIONS[section] + ':', text])
    settings = answering_settings(profile, today)
    if settings: lines.extend(['', "Answering settings (the applicant's own decisions for these question classes):", *settings.values()])
    if declared: lines.extend(['', 'Standard declarations:', *declared.values()])
    lines.extend(['', 'Filling preferences (Profile facts and explicit preferences take precedence):', *filling_defaults().values()])
    dates = history_form_dates(profile)
    if dates:
        lines.extend(['', 'History date values for full-date controls (filling preference):',
                      *[f'{path}: {value}' for path, value in dates.items()]])
    return '\n'.join(lines)
