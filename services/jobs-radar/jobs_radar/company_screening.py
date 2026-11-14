"""Public job facts passed to initial screening."""
from .geography import screening_locations, non_us_only

# Public job facts only. Keep eligibility and source evidence together; never
# pass raw ingestion records or application/Profile data to the screening model.
SOURCE_FIELDS = ('company', 'title', 'locations', 'repository', 'category', 'source_category',
                 'section', 'sponsorship', 'degrees', 'description', 'description_complete',
                 'terms', 'salary', 'source_url', 'apply_url')


def source_input(source):
    return {key: source.get(key) for key in SOURCE_FIELDS}


def public_input(row, reference):
    return {'id': reference, 'kind': row['kind'], 'company': row['company'], 'title': row['title'],
            'locations': screening_locations(row['all_sources']),
            'foreign_only_confirmed': non_us_only(screening_locations(row['all_sources'])),
            'sources': [source_input(s) for s in row['all_sources']]}
