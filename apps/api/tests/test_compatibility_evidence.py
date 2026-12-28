from dataclasses import replace
from datetime import datetime, timedelta, timezone

import pytest

from booker_api.compatibility_evidence import load_public_compatibility_evidence
from booker_api.event_compatibility import CompatibilityContext, ResourceRef, evaluate_compatibility
from booker_api.models import Artist, AvailabilitySlot, Venue
from tests.conftest import auth_header, publish_artist, publish_venue, register


@pytest.fixture
def candidate(client, SessionLocal):
    owner = register(client, "compatibility-venue@booker.test")
    headers = auth_header(owner["token"])
    org = client.post("/orgs", json={"name": "Venue", "kind": "venue"}, headers=headers).json()
    venue = client.post("/venues", json={"organization_id": org["id"], "name": "Venue", "capacity": 120}, headers=headers).json()
    second = client.post(f"/venues/{venue['id']}/halls", json={"name": "Основной зал", "capacity": 50}, headers=headers).json()
    foreign = client.post("/venues", json={"organization_id": org["id"], "name": "Foreign", "capacity": 120}, headers=headers).json()
    artist_owner = register(client, "compatibility-artist@booker.test")
    artist_headers = auth_header(artist_owner["token"])
    aorg = client.post("/orgs", json={"name": "Artist", "kind": "artist"}, headers=artist_headers).json()
    artist = client.post("/artists", json={"organization_id": aorg["id"], "name": "DJ", "category": "dj"}, headers=artist_headers).json()

    now = datetime.now(timezone.utc)
    # Explicit cross-midnight Moscow window.
    start = (now + timedelta(days=10)).replace(hour=20, minute=0, second=0, microsecond=0)
    end = start + timedelta(hours=3)
    broad_start = start - timedelta(minutes=10)
    broad_end = end + timedelta(hours=1)
    with SessionLocal() as db:
        for kind, rid in (("hall", venue["hall_id"]), ("hall", second["id"]),
                          ("hall", foreign["hall_id"]), ("artist", artist["id"])):
            db.add(AvailabilitySlot(resource_type=kind, resource_id=rid, starts_at=broad_start,
                                    ends_at=broad_end, status="open"))
        db.commit()
    publish_venue(client, owner, venue["id"])
    publish_venue(client, owner, foreign["id"])
    publish_artist(client, artist_owner, artist["id"])

    return CompatibilityContext(venue["id"], venue["hall_id"], 100, start, end, now, (artist["id"],),
                                True, True, (("sound", 1),)), second["id"], foreign["hall_id"]


def test_exact_public_interval_without_capacity_or_rider_attestation(SessionLocal, candidate):
    ctx, _, _ = candidate
    with SessionLocal() as db:
        ev = load_public_compatibility_evidence(db, ctx)
        assert not db.new and not db.dirty and not db.deleted
    assert ev.hall_capacity is None and ev.hall_owner_public is False
    assert ev.equipment is None and ev.assembly_windows is None
    assert {w.resource for w in ev.published_windows} == {
        ResourceRef("hall", ctx.hall_id, ctx.venue_id), ResourceRef("artist", ctx.artist_ids[0]),
    }
    # Do not expose the real slot's wider bounds or private confirmation horizon.
    assert all(w.starts_at == ctx.starts_at and w.ends_at == ctx.ends_at
               and w.confirmed_through == ctx.ends_at for w in ev.published_windows)
    result = evaluate_compatibility(ctx, ev)
    assert result.overall == "unknown"
    assert {c.dimension: c.state for c in result.checks} == {
        "capacity": "unknown", "interval": "match", "assembly": "unknown", "equipment": "unknown",
    }


@pytest.mark.parametrize("blocker", ["held", "confirmed", "busy", "buffer"])
def test_same_named_hall_is_not_candidate_and_masks_remain_generic(SessionLocal, candidate, blocker):
    ctx, other, _ = candidate
    with SessionLocal() as db:
        starts, ends, buffer = ctx.starts_at, ctx.ends_at, 0
        if blocker == "buffer":
            starts = ctx.ends_at + timedelta(hours=2)
            ends = starts + timedelta(hours=1)
            buffer = 180
        db.add(AvailabilitySlot(resource_type="hall", resource_id=ctx.hall_id, starts_at=starts,
                                ends_at=ends, status="busy" if blocker == "buffer" else blocker,
                                buffer_before_min=buffer))
        db.commit()
        ev = load_public_compatibility_evidence(db, ctx)
        other_ev = load_public_compatibility_evidence(db, replace(ctx, hall_id=other))
    assert {w.resource.kind for w in ev.published_windows} == {"artist"}
    assert {w.resource.id for w in other_ev.published_windows} == {other, ctx.artist_ids[0]}
    assert evaluate_compatibility(ctx, ev).checks[1].reason == "needs_confirmation"


@pytest.mark.parametrize("which", ["foreign_hall", "revoked_venue", "revoked_artist", "research", "legacy", "past", "naive"])
def test_untrusted_candidate_returns_no_evidence(SessionLocal, candidate, which):
    ctx, _, foreign = candidate
    with SessionLocal() as db:
        venue = db.get(Venue, ctx.venue_id)
        artist = db.get(Artist, ctx.artist_ids[0])
        if which == "foreign_hall":
            ctx = replace(ctx, hall_id=foreign)
        elif which == "revoked_venue":
            venue.publication_enabled = False
        elif which == "revoked_artist":
            artist.publication_enabled = False
        elif which == "research":
            venue.availability_mode = "research"
        elif which == "legacy":
            venue.source_type = "automated_import"
        elif which == "past":
            ctx = replace(ctx, starts_at=ctx.now - timedelta(days=1), ends_at=ctx.now, now=ctx.now - timedelta(days=2))
        elif which == "naive":
            ctx = replace(ctx, starts_at=ctx.starts_at.replace(tzinfo=None))
        db.commit()
        ev = load_public_compatibility_evidence(db, ctx)
    assert ev.published_windows == ()
    assert ev.hall_capacity is None


def test_revoke_after_read_discards_evidence(SessionLocal, candidate, monkeypatch):
    from booker_api import compatibility_evidence

    ctx, _, _ = candidate
    original = compatibility_evidence._compare_date_availability

    def revoke_after_read(db, *args, **kwargs):
        result = original(db, *args, **kwargs)
        if args[0] == "artist":
            db.get(Venue, ctx.venue_id).publication_enabled = False
            db.commit()
        return result

    monkeypatch.setattr(compatibility_evidence, "_compare_date_availability", revoke_after_read)
    with SessionLocal() as db:
        ev = load_public_compatibility_evidence(db, ctx)
    assert ev.published_windows == ()


def test_dirty_session_does_not_flush_or_override_pending_supplier_change(SessionLocal, candidate):
    ctx, _, _ = candidate
    with SessionLocal() as db:
        row = db.get(Venue, ctx.venue_id)
        row.publication_enabled = False
        ev = load_public_compatibility_evidence(db, ctx)
        assert not row.publication_enabled and row in db.dirty
        assert ev.published_windows == ()
        db.rollback()


def test_horizon_reduced_after_read_omits_venue_signal(SessionLocal, candidate, monkeypatch):
    from booker_api import compatibility_evidence

    ctx, _, _ = candidate
    ctx = replace(ctx, starts_at=ctx.starts_at+timedelta(days=50), ends_at=ctx.ends_at+timedelta(days=50))
    with SessionLocal() as db:
        for resource_type, resource_id in (("hall", ctx.hall_id), ("artist", ctx.artist_ids[0])):
            db.add(AvailabilitySlot(
                resource_type=resource_type, resource_id=resource_id, starts_at=ctx.starts_at,
                ends_at=ctx.ends_at, status="open",
            ))
        db.commit()
    original = compatibility_evidence._compare_date_availability

    def shorten_after_read(db, *args, **kwargs):
        result = original(db, *args, **kwargs)
        if args[0] == "artist":
            db.get(Venue, ctx.venue_id).calendar_confirmed_through = ctx.now+timedelta(days=45)
            db.commit()
        return result

    monkeypatch.setattr(compatibility_evidence, "_compare_date_availability", shorten_after_read)
    with SessionLocal() as db:
        ev = load_public_compatibility_evidence(db, ctx)
    assert {w.resource.kind for w in ev.published_windows} == {"artist"}
