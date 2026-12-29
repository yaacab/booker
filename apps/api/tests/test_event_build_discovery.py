from dataclasses import replace
from datetime import timedelta

import pytest
from sqlalchemy import event

from booker_api.event_build_discovery import (
    DiscoveryContext,
    discover_public_pools,
    evaluate_public_candidates,
)
from booker_api.event_build_preview import PinnedItem, RankRequest
from booker_api.models import Artist, ArtistTariff, User, Venue
from tests.test_compatibility_evidence import candidate  # noqa: F401


def request(**changes):
    return RankRequest(**{
        "required_slots": ("music", "space"),
        "optional_slots": (),
        "pins": (),
        "budget_rub": 500_000,
        "slot_types": (("music", "artist"), ("space", "venue")),
        **changes,
    })


def discovery(ctx):
    return DiscoveryContext(
        city="Москва", starts_at=ctx.starts_at, ends_at=ctx.ends_at,
        guest_count=ctx.guest_count, artist_categories=(("music", "dj"),),
        requires_assembly=ctx.requires_assembly,
        requires_equipment=ctx.requires_equipment,
        equipment_requirements=ctx.equipment_requirements,
    )


def test_discovery_same_name_halls_exact_ids_and_unknown_hall_price(
    SessionLocal, candidate,  # noqa: F811
):
    ctx, second, _ = candidate
    with SessionLocal() as db:
        db.add(ArtistTariff(artist_id=ctx.artist_ids[0], title="exact", hours=3,
                           honorarium_rub=123_000))
        db.commit()
        result = discover_public_pools(db, request(), discovery(ctx))
        assert not db.new and not db.dirty and not db.deleted
        pools = {p.slot: p.items for p in result.pools}
        assert pools["music"][0].from_rub == 123_000  # not smaller 2h package
        assert {item.hall_id for item in pools["space"] if item.resource_id == ctx.venue_id} == {
            ctx.hall_id, second,
        }
        assert all(item.from_rub is None for item in pools["space"])
        evaluated = evaluate_public_candidates(db, request(), discovery(ctx), result)
        assert evaluated.candidates
        assert all(row.compatibility == "unknown" for row in evaluated.candidates)
        assert all(isinstance(item.from_rub, (int, type(None)))
                   for row in evaluated.candidates for item in row.items)


def test_pins_bypass_scan_but_not_scope_or_revoke(SessionLocal, candidate):  # noqa: F811
    ctx, second, foreign = candidate
    r = request(pins=(PinnedItem("music", "artist", ctx.artist_ids[0], None),
                      PinnedItem("space", "venue", ctx.venue_id, second)))
    with SessionLocal() as db:
        result = discover_public_pools(db, r, discovery(ctx))
        assert result.complete
        pools = {p.slot: p.items for p in result.pools}
        assert pools["music"][0].from_rub is None  # only short tariff
        assert [item.hall_id for item in pools["space"]] == [second]
        assert len(evaluate_public_candidates(db, r, discovery(ctx), result).candidates) == 1
        invalid = replace(r, pins=(PinnedItem("space", "venue", ctx.venue_id, foreign),))
        assert not {p.slot: p.items for p in
                discover_public_pools(db, invalid, discovery(ctx)).pools}["space"]
        db.get(Venue, ctx.venue_id).publication_enabled = False
        db.commit()
        assert not evaluate_public_candidates(db, r, discovery(ctx), result).candidates


def test_qa_exclusion_and_no_dml(SessionLocal, candidate):  # noqa: F811
    ctx, _, _ = candidate
    with SessionLocal() as db:
        qa = db.query(User).filter(User.email == "compatibility-artist@booker.test").one()
        qa.email = "synthetic@qa.bukergo.ru"
        db.commit()
        statements = []

        def observed(conn, cursor, statement, params, context, executemany):
            statements.append(statement.strip().split()[0].upper())

        event.listen(db.bind, "before_cursor_execute", observed)
        try:
            result = discover_public_pools(db, request(), discovery(ctx))
            assert not {p.slot: p.items for p in result.pools}["music"]
            assert not evaluate_public_candidates(db, request(), discovery(ctx), result).candidates
        finally:
            event.remove(db.bind, "before_cursor_execute", observed)
        assert set(statements) <= {"SELECT", "WITH"}


def test_wrong_category_city_and_invalid_dates(SessionLocal, candidate):  # noqa: F811
    ctx, _, _ = candidate
    criteria = discovery(ctx)
    with SessionLocal() as db:
        result = discover_public_pools(db, request(), replace(criteria, city="Другой город"))
        assert all(not pool.items for pool in result.pools)
        result = discover_public_pools(
            db, request(), replace(criteria, artist_categories=(("music", "host"),)),
        )
        assert not {p.slot: p.items for p in result.pools}["music"]
        with pytest.raises(ValueError):
            discover_public_pools(db, request(), replace(criteria, ends_at=ctx.starts_at))
        with pytest.raises(ValueError):
            discover_public_pools(db, request(), replace(criteria, artist_categories=()))
        with pytest.raises(ValueError):
            discover_public_pools(
                db, request(), replace(criteria, starts_at=ctx.starts_at.replace(tzinfo=None)),
            )


def test_dirty_session_rejected_without_flush(SessionLocal, candidate):  # noqa: F811
    ctx, _, _ = candidate
    with SessionLocal() as db:
        row = db.get(Artist, ctx.artist_ids[0])
        row.publication_enabled = False
        with pytest.raises(ValueError):
            discover_public_pools(db, request(), discovery(ctx))
        assert row in db.dirty
        db.rollback()


def test_bounded_scan_is_explicit_incomplete(SessionLocal, candidate, monkeypatch):  # noqa: F811
    from booker_api import event_build_discovery

    ctx, _, _ = candidate
    calls = []

    def capped(db, **kwargs):
        calls.append(kwargs)
        row = db.get(Artist, ctx.artist_ids[0])
        return ([("artist", row)], True)

    monkeypatch.setattr(event_build_discovery, "_search_page_candidates", capped)
    with SessionLocal() as db:
        r = request(required_slots=("music",), slot_types=(("music", "artist"),))
        result = discover_public_pools(db, r, discovery(ctx))
    assert not result.complete
    assert len(calls) == 1
    assert calls[0]["category"] == "dj"
    assert len(result.pools[0].items) == 1


def test_stale_context_cannot_reuse_pools(SessionLocal, candidate):  # noqa: F811
    ctx, _, _ = candidate
    with SessionLocal() as db:
        result = discover_public_pools(db, request(), discovery(ctx))
        with pytest.raises(ValueError):
            evaluate_public_candidates(
                db, request(), replace(discovery(ctx), ends_at=ctx.ends_at+timedelta(hours=1)),
                result,
            )


def test_exact_adapter_called_for_selected_hall_not_same_name(
    SessionLocal, candidate, monkeypatch,  # noqa: F811
):
    from booker_api import event_build_discovery
    from booker_api.models import AvailabilitySlot

    ctx, second, _ = candidate
    r = request(pins=(PinnedItem("music", "artist", ctx.artist_ids[0], None),
                      PinnedItem("space", "venue", ctx.venue_id, second)))
    observed = []
    actual = event_build_discovery.load_public_compatibility_evidence

    def observe(db, context):
        evidence = actual(db, context)
        observed.append((context, evidence))
        return evidence

    monkeypatch.setattr(event_build_discovery, "load_public_compatibility_evidence", observe)
    with SessionLocal() as db:
        db.add(AvailabilitySlot(
            resource_type="hall", resource_id=second, starts_at=ctx.starts_at,
            ends_at=ctx.ends_at, status="busy",
        ))
        db.commit()
        result = discover_public_pools(db, r, discovery(ctx))
        evaluated = evaluate_public_candidates(db, r, discovery(ctx), result)
    assert len(evaluated.candidates) == 1
    assert evaluated.candidates[0].compatibility == "unknown"
    assert len(observed) == 1
    assert observed[0][0].hall_id == second
    assert all(w.resource.kind != "hall" for w in observed[0][1].published_windows)


def test_composition_evaluation_limit_no_silent_cutoff(SessionLocal, candidate, monkeypatch):  # noqa: F811
    from booker_api import event_build_discovery
    from booker_api.event_build_candidates import EnumerationLimitExceeded, SlotPool
    from booker_api.event_build_preview import BuildItem

    ctx, _, _ = candidate
    criteria = discovery(ctx)
    r = request()
    pools = (
        SlotPool("music", tuple(BuildItem("music", "artist", f"a{i}", None, None)
                                for i in range(5))),
        SlotPool("space", tuple(BuildItem("space", "venue", f"v{i}", "h", None)
                                for i in range(4))),
    )
    result = event_build_discovery.DiscoveryResult(r, criteria, pools, False)
    monkeypatch.setattr(event_build_discovery, "discover_public_pools", lambda *_: result)

    def fail_if_called(*args):
        pytest.fail("Overflow must stop before compatibility queries")

    monkeypatch.setattr(
        event_build_discovery, "load_public_compatibility_evidence", fail_if_called,
    )
    with SessionLocal() as db, pytest.raises(EnumerationLimitExceeded):
        evaluate_public_candidates(db, r, criteria, result)


def test_private_oversized_pin_indistinguishable_from_absent(
    SessionLocal, candidate,  # noqa: F811
):
    from booker_api.models import AvailabilitySlot, VenueHall
    from booker_api.publication_eligibility import (
        bounded_venue_publication_eligibility,
        venue_publication_eligibility,
    )

    ctx, _, _ = candidate
    criteria = discovery(ctx)
    absent = request(pins=(PinnedItem("space", "venue", "missing", "h"),))
    pinned = request(pins=(PinnedItem("space", "venue", ctx.venue_id, ctx.hall_id),))
    with SessionLocal() as db:
        venue = db.get(Venue, ctx.venue_id)
        for i in range(7):
            hall = VenueHall(venue_id=venue.id, name=f"Extra {i}", capacity=100)
            db.add(hall)
            db.flush()
            db.add(AvailabilitySlot(
                resource_type="hall", resource_id=hall.id, starts_at=ctx.starts_at,
                ends_at=ctx.ends_at, status="open",
            ))
        venue.publication_enabled = False
        db.commit()
        private_result = discover_public_pools(db, pinned, criteria)
        absent_result = discover_public_pools(db, absent, criteria)
        assert private_result.complete == absent_result.complete
        assert private_result.pools == absent_result.pools
        # A genuinely public over-cap profile may be marked incomplete.
        venue.publication_enabled = True
        db.commit()
        assert bounded_venue_publication_eligibility(
            db, venue, required_through=ctx.ends_at,
        ) == venue_publication_eligibility(db, venue, required_through=ctx.ends_at)
        public_result = discover_public_pools(db, pinned, criteria)
        assert not public_result.complete
        assert not {p.slot: p.items for p in public_result.pools}["space"]
        # A guessed hall is not a valid pin even when the venue itself is public.
        bad_hall = replace(pinned, pins=(PinnedItem("space", "venue", venue.id, "missing"),))
        bad_result = discover_public_pools(db, bad_hall, criteria)
        assert bad_result.complete == absent_result.complete
        assert bad_result.pools == absent_result.pools
        # Necessary flags alone do not prove full eligibility.
        venue.calendar_confirmed_through = ctx.starts_at
        db.commit()
        ineligible = discover_public_pools(db, pinned, criteria)
        assert ineligible.complete == absent_result.complete
        assert ineligible.pools == absent_result.pools
        assert bounded_venue_publication_eligibility(
            db, venue, required_through=ctx.ends_at,
        ) == venue_publication_eligibility(db, venue, required_through=ctx.ends_at)
        venue.calendar_confirmed_through = ctx.starts_at + timedelta(days=90)
        qa = db.query(User).filter(User.email == "compatibility-venue@booker.test").one()
        qa.email = "synthetic-venue@qa.bukergo.ru"
        db.commit()
        qa_result = discover_public_pools(db, pinned, criteria)
        assert qa_result.complete == absent_result.complete
        assert qa_result.pools == absent_result.pools


@pytest.mark.parametrize("category", ["arbitrary", "DJ", "venue"])
def test_category_code_must_be_supported(SessionLocal, candidate, category):  # noqa: F811
    ctx, _, _ = candidate
    with SessionLocal() as db, pytest.raises(ValueError):
        discover_public_pools(
            db, request(), replace(discovery(ctx), artist_categories=(("music", category),)),
        )


def test_equipment_requirements_cannot_be_ignored(SessionLocal, candidate):  # noqa: F811
    ctx, _, _ = candidate
    with SessionLocal() as db, pytest.raises(ValueError):
        discover_public_pools(db, request(), replace(discovery(ctx), requires_equipment=False))
