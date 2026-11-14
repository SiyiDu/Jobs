"""Company-name normalization for company keys and the owner's excluded companies."""
import re
import unicodedata


def normalize_company(name):
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", name or "").casefold()).strip()
