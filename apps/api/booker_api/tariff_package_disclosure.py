"""Pure fingerprint binding for a future explicit public-package disclosure.

A digest is not authorization, consent, or a credential. The caller must verify
real organization authority, actual hall membership and the exact reviewed
public disclosure, invalidate it atomically on edits/revocation, and apply
existing public-profile eligibility. Free-text validity cannot establish that
it contains no private or personal information. Never expose the digest publicly.
"""

import hashlib
import hmac
import json
import re

from booker_api.tariff_package import PackageRole, read_public_package

_DOMAIN = "booker.tariff-package-disclosure.v1"
_HASH_PATTERN = re.compile(r"[0-9a-f]{64}")


def _valid_identity(value: object) -> bool:
    return isinstance(value, str) and 1 <= len(value) <= 36 and value.strip() == value


def tariff_package_disclosure_digest(
    raw: str | None,
    *,
    role: PackageRole,
    profile_id: str,
    tariff_id: str,
    title: str,
    honorarium_rub: int,
    artist_hours: int | None = None,
) -> str | None:
    """Return only a canonical SHA-256 digest, or None if not eligible for review."""
    if role not in ("artist", "venue") or not all(
        _valid_identity(value) for value in (profile_id, tariff_id)
    ):
        return None
    if not isinstance(title, str) or not title.strip() or len(title) > 255:
        return None
    if type(honorarium_rub) is not int or not 1 <= honorarium_rub <= 2_147_483_647:
        return None
    if role == "artist":
        if type(artist_hours) is not int or not 1 <= artist_hours <= 24:
            return None
    elif artist_hours is not None:
        return None

    package = read_public_package(raw, role=role)
    # Version alone, null fields and empty containers contain no declared facts.
    if not package or not any(value for key, value in package.items() if key != "version"):
        return None
    snapshot = {
        "domain": _DOMAIN,
        "role": role,
        "profile_id": profile_id,
        "tariff_id": tariff_id,
        "title": title,
        "honorarium_rub": honorarium_rub,
        "package": package,
    }
    if role == "artist":
        # Legacy hours are bound for invalidation only; never inferred as a declared duration.
        snapshot["artist_hours"] = artist_hours
    try:
        payload = json.dumps(
            snapshot,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
            allow_nan=False,
        ).encode("utf-8")
    except (ValueError, TypeError, UnicodeError):
        return None
    return hashlib.sha256(payload).hexdigest()


def matches_tariff_package_disclosure(
    stored_digest: str | None, current_digest: str | None
) -> bool:
    """Match only two exact lowercase SHA-256 hex digests, never unknowns."""
    return (
        isinstance(stored_digest, str)
        and isinstance(current_digest, str)
        and _HASH_PATTERN.fullmatch(stored_digest) is not None
        and _HASH_PATTERN.fullmatch(current_digest) is not None
        and hmac.compare_digest(stored_digest, current_digest)
    )
