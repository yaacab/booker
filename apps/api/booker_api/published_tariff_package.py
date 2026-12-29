"""Pure, fail-closed projection for a future public package response.

Not wired to any route. Callers must supply the actual public-profile result
(without any private owner/admin bypass or demo-only eligibility), current
same-venue public hall IDs, and an exact tariff snapshot including the current
persisted digest and revision read together. Opaque revisions prevent stale
opt-in at the write boundary; a valid UUID alone is not consent and this helper
cannot authenticate a caller-supplied historical pair. Do not copy private
rider, contact or workspace data into a package. Validation cannot prove that
supplier-entered free text contains no private information.
"""

from uuid import UUID

from booker_api.tariff_package import PackageRole, read_public_package
from booker_api.tariff_package_disclosure import (
    matches_tariff_package_disclosure,
    tariff_package_disclosure_digest,
)


def project_published_tariff_package(
    *,
    role: PackageRole,
    profile_id: str,
    tariff_id: str,
    title: str,
    honorarium_rub: int,
    raw: str | None,
    stored_digest: str | None,
    stored_revision: str | None,
    public_eligible: bool,
    artist_hours: int | None = None,
    venue_source_type: str | None = None,
    venue_listing_origin: str | None = None,
    venue_availability_mode: str | None = None,
    venue_is_claimed: bool = False,
    venue_public_hall_ids: set[str] | frozenset[str] | None = None,
) -> dict | None:
    """Return only the explicitly disclosed package; otherwise omit the field.

    Neither private draft metadata nor a derived price, duration or capacity
    is projected. Source/availability checks here intentionally mirror the
    existing owner-backed venue comparison boundary, not research listings.
    """
    if public_eligible is not True or not isinstance(stored_revision, str):
        return None
    try:
        token = UUID(stored_revision)
    except ValueError:
        return None
    if token.version != 4 or str(token) != stored_revision:
        return None
    if role == "venue" and (
        venue_source_type != "owner_submission"
        or venue_listing_origin != "owner"
        or venue_availability_mode != "owner"
        or venue_is_claimed is not True
        or not isinstance(venue_public_hall_ids, (set, frozenset))
    ):
        return None
    current_digest = tariff_package_disclosure_digest(
        raw, role=role, profile_id=profile_id, tariff_id=tariff_id,
        title=title, honorarium_rub=honorarium_rub, artist_hours=artist_hours,
    )
    if not matches_tariff_package_disclosure(stored_digest, current_digest):
        return None
    package = read_public_package(raw, role=role)
    if package is None:
        return None
    hall_id = package.get("venue", {}).get("hall_id")
    if hall_id is not None and (
        venue_public_hall_ids is None or hall_id not in venue_public_hall_ids
    ):
        return None
    return package
