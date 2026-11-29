import re
import unicodedata
from urllib.parse import quote
from uuid import UUID


def review_csv_disposition(name: str, target_id: UUID) -> str:
    """Make a portable CSV attachment name from the saved analysis name."""
    normalized = unicodedata.normalize("NFKC", name).lower()
    stem = "".join(
        char if char.isalnum() or unicodedata.category(char).startswith("M") else "-"
        for char in normalized
    )
    stem = re.sub("-+", "-", stem).strip("-")
    # Leave room for the suffix under common 255-byte filesystem limits.
    stem = stem.encode("utf-8")[:220].decode("utf-8", errors="ignore").rstrip("-")
    fallback = f"analysis-{target_id}-reviews.csv"
    if not any(char.isalnum() for char in stem):
        return f'attachment; filename="{fallback}"'
    filename = f"{stem}-reviews.csv"
    if filename.isascii():
        return f'attachment; filename="{filename}"'
    return f"""attachment; filename="{fallback}"; filename*=UTF-8''{quote(filename)}"""
