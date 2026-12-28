"""Internal adapter: exact-resource published interval signals, never bookability.

Uses the same conservative query as compare, restricting it to the selected
hall before testing the interval. The result contains only the requested
boundary (not slot IDs, native window sizes, peers, busy/hold reasons or
confirmation horizons). No route, device-facing API or publication is wired.

Current hall capacity columns lack provenance to distinguish an actual supplied
value from defaults/imports, so do not project attestations. No raw rider or
private tariff data is read. An eventual caller must bind the context to a
scoped event or authenticated draft independently, use a fresh read-only
session, and fail closed on database errors; the result is not a reservation.
"""
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from booker_api.event_compatibility import (
    CompatibilityContext,
    CompatibilityEvidence,
    PublishedWindow,
    ResourceRef,
    _context_valid,
)
from booker_api.models import Artist, Venue, VenueHall
from booker_api.publication_eligibility import target_is_public
from booker_api.routers.shortlists import (
    MSK,
    _compare_date_availability,
    _compare_day,
    _guest_fit_halls,
)
from booker_api.security import aware, now


def _targets(
    db: Session, context: CompatibilityContext,
) -> tuple[Venue, list[Artist]] | None:
    venue = db.get(Venue, context.venue_id, populate_existing=True)
    hall = db.get(VenueHall, context.hall_id, populate_existing=True)
    if (
        venue is None or hall is None or hall.venue_id != venue.id
        # The existing recorded-fit helper also gates owner-submission source,
        # claimant and owner calendar. Min=1 filters invalid records only;
        # it is NOT used as attestation of the requested guest count.
        or _guest_fit_halls(venue, [hall], 1) != [hall.id]
        or not target_is_public(db, "venue", venue.id)
    ):
        return None
    artists = []
    for artist_id in context.artist_ids:
        artist = db.get(Artist, artist_id, populate_existing=True)
        if artist is None or not target_is_public(db, "artist", artist.id):
            return None
        artists.append(artist)
    return venue, artists


def _signal(
    resource: ResourceRef, starts_at: datetime, ends_at: datetime,
) -> PublishedWindow:
    # Only the public "covers requested interval" signal survives.
    return PublishedWindow(resource, starts_at, ends_at, ends_at, True)


def load_public_compatibility_evidence(
    db: Session, context: CompatibilityContext,
) -> CompatibilityEvidence:
    """Return read-only exact candidate evidence, unknown if any scope is invalid."""
    unknown = CompatibilityEvidence(context)
    if not _context_valid(context) or db.new or db.dirty or db.deleted:
        return unknown
    current = max(now(), context.now.astimezone(timezone.utc))
    start = context.starts_at.astimezone(timezone.utc)
    end = context.ends_at.astimezone(timezone.utc)
    if start <= current:
        return unknown
    try:
        # Derive Moscow calendar day from the explicit instant, never date-only
        # guesses; both offsets must remain representable.
        date = start.astimezone(MSK).date().isoformat()
        end.astimezone(MSK)
        _, day_start, day_end = _compare_day(date, current=current)
    except (ValueError, OverflowError):
        return unknown
    with db.no_autoflush:
        selected = _targets(db, context)
        if selected is None:
            return unknown
        venue, artists = selected
        venue_result = _compare_date_availability(
            db, "venue", [venue], {venue.id: [context.hall_id]},
            day_start, day_end, interval=(start, end), current=current,
        )
        artist_result = _compare_date_availability(
            db, "artist", artists, {artist.id: [artist.id] for artist in artists},
            day_start, day_end, interval=(start, end), current=current,
        ) if artists else {}
        # Re-read current eligibility before returning any result. This is a
        # point-in-time preview, not locking of calendars or publication state.
        reread = _targets(db, context)
        if reread is None or start <= now():
            return unknown
        current_venue, current_artists = reread
        windows = []
        if (
            venue_result.get(context.venue_id) == "published_open"
            and current_venue.calendar_confirmed_through is not None
            and aware(current_venue.calendar_confirmed_through) >= end
        ):
            windows.append(_signal(ResourceRef("hall", context.hall_id, context.venue_id), start, end))
        for artist in current_artists:
            if (
                artist_result.get(artist.id) == "published_open"
                and artist.calendar_confirmed_through is not None
                and aware(artist.calendar_confirmed_through) >= end
            ):
                windows.append(_signal(ResourceRef("artist", artist.id), start, end))
        return CompatibilityEvidence(context, published_windows=tuple(windows))
