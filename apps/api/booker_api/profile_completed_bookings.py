"""Aggregate current exact-profile platform Completed bookings; no public/authorization policy.

This is a count of platform states, not a verified performance, unique event,
payment or independently verified experience count. Callers must separately
authorize profile access/disclosure. Current hall ownership is checked, never
reconstructed from deleted or mismatched resources. Historical reassignment of
a hall within the same organization by direct database changes cannot be
distinguished because hall requests have no immutable venue snapshot.
"""

from collections.abc import Mapping
from typing import Literal

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from booker_api.models import (
    Artist,
    AvailabilitySlot,
    Booking,
    Offer,
    Organization,
    Request,
    Venue,
    VenueHall,
)


def profile_completed_booking_counts(
    db: Session,
    role: Literal["artist", "venue"],
    profile_orgs: Mapping[str, str],
) -> dict[str, int]:
    """One grouped read for 1–4 current exact profile/expected-org identities.

    Verified current identities with no matching rows have a true zero for this
    strictly scoped aggregate; missing/wrong-org identities are omitted. The
    helper does not return IDs of bookings, customers, events or slots. It never
    flushes unrelated pending changes, and does not alter any database record.
    """
    if role not in ("artist", "venue") or len(profile_orgs) > 4:
        raise ValueError("Expected artist or venue and at most four profile identities")
    if not profile_orgs:
        return {}

    profile = Artist if role == "artist" else Venue
    candidates = (
        select(profile.id.label("profile_id"), profile.organization_id.label("org_id"))
        .select_from(profile)
        .join(Organization, Organization.id == profile.organization_id)
        .where(
            or_(
                *[
                    and_(profile.id == profile_id, profile.organization_id == org_id)
                    for profile_id, org_id in profile_orgs.items()
                ]
            )
        )
        .cte("completed_profiles")
    )
    base = select(
        candidates.c.profile_id,
        func.count(func.distinct(Booking.id)).label("completed_count"),
    ).select_from(candidates)

    if role == "artist":
        matches = (
            base.join(
                Request,
                and_(
                    Request.resource_type == "artist",
                    Request.resource_id == candidates.c.profile_id,
                    Request.supplier_org_id == candidates.c.org_id,
                ),
            )
            .join(Offer, Offer.request_id == Request.id)
            .join(
                Booking,
                and_(
                    Booking.offer_id == Offer.id,
                    Booking.event_id == Request.event_id,
                    Booking.status == "Completed",
                ),
            )
            .join(
                AvailabilitySlot,
                and_(
                    AvailabilitySlot.id == Booking.slot_id,
                    AvailabilitySlot.resource_type == "artist",
                    AvailabilitySlot.resource_id == candidates.c.profile_id,
                ),
            )
        )
    else:
        # Start with the actual booked slot's current hall, not all halls
        # crossed with a venue request. Direct venue and exact-hall requests
        # must both agree with that same hall's current ownership.
        matches = (
            base.join(VenueHall, VenueHall.venue_id == candidates.c.profile_id)
            .join(
                AvailabilitySlot,
                and_(
                    AvailabilitySlot.resource_type == "hall",
                    AvailabilitySlot.resource_id == VenueHall.id,
                ),
            )
            .join(
                Booking,
                and_(
                    Booking.slot_id == AvailabilitySlot.id,
                    Booking.status == "Completed",
                ),
            )
            .join(Offer, Offer.id == Booking.offer_id)
            .join(
                Request,
                and_(
                    Request.id == Offer.request_id,
                    Request.event_id == Booking.event_id,
                    Request.supplier_org_id == candidates.c.org_id,
                    or_(
                        and_(
                            Request.resource_type == "venue",
                            Request.resource_id == candidates.c.profile_id,
                        ),
                        and_(Request.resource_type == "hall", Request.resource_id == VenueHall.id),
                    ),
                ),
            )
        )

    counts = matches.group_by(candidates.c.profile_id).subquery()
    statement = (
        select(
            candidates.c.profile_id,
            func.coalesce(counts.c.completed_count, 0),
        )
        .select_from(candidates)
        .outerjoin(
            counts,
            counts.c.profile_id == candidates.c.profile_id,
        )
    )
    with db.no_autoflush:
        return {profile_id: int(count) for profile_id, count in db.execute(statement)}
