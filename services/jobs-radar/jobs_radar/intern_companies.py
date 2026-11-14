"""Company-name normalization for company keys."""
import re
import unicodedata


def normalize_company(name):
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", name or "").casefold()).strip()
