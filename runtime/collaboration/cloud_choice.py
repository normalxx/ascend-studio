"""Select the partner lane for a pair of model profiles."""
DEFAULT_MODEL = "partner"


def cloud_lane(cards):
    models=[key for key in cards if key!='local']
    if len(models)!=1:
        raise ValueError('Collaboration requires exactly one cloud model')
    return models[0]
