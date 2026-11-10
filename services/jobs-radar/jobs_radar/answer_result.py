"""Wire format of one answered field; no semantic proof gates."""
import copy


def result(field, profile_id, version, kind='unknown', value=None, **metadata):
    return {
        'fieldId': field['fieldId'], 'kind': kind, 'value': value,
        'questionZh': '', 'answerZh': '', 'reasonZh': '缺少作答所需的信息',
        **metadata,
        'binding': {'profileId': profile_id, 'profileVersion': version,
                    'field': copy.deepcopy(field)},
    }
