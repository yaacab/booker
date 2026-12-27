"""A future public projection is opt-in only; never return private metadata."""

from copy import deepcopy
from uuid import uuid4

import pytest

from booker_api.published_tariff_package import project_published_tariff_package
from booker_api.tariff_package import serialize_public_package
from booker_api.tariff_package_disclosure import tariff_package_disclosure_digest

PACKAGE = {
    "version": 1,
    "tariff_unit": "event",
    "duration_minutes": 45,
    "items": [
        {"category": "equipment", "label": "Микрофон", "fulfilment": "included", "quantity": 2},
        {"category": "travel", "label": "Выезд", "fulfilment": "paid_extra",
         "extra_amount_rub": 1000, "basis": "поездка"},
    ],
}


def _context(role, *, package=None):
    value = deepcopy(PACKAGE if package is None else package)
    if package is None and role == "venue":
        value["venue"] = {"hall_id": "own-hall"}
    facts = {
        "role": role,
        "profile_id": "profile-one",
        "tariff_id": "tariff-one",
        "title": "Тариф",
        "honorarium_rub": 90000,
        "artist_hours": 2 if role == "artist" else None,
    }
    raw = serialize_public_package(value, role=role)
    return {
        **facts,
        "raw": raw,
        "stored_digest": tariff_package_disclosure_digest(raw, **facts),
        "stored_revision": str(uuid4()),
        "public_eligible": True,
        "venue_source_type": "owner_submission" if role == "venue" else None,
        "venue_listing_origin": "owner" if role == "venue" else None,
        "venue_availability_mode": "owner" if role == "venue" else None,
        "venue_is_claimed": role == "venue",
        "venue_public_hall_ids": {"own-hall"} if role == "venue" else None,
    }


@pytest.mark.parametrize("role", ["artist", "venue"])
def test_only_validated_exact_package_is_returned(role):
    context = _context(role)
    result = project_published_tariff_package(**context)
    assert result == {**PACKAGE, **({"venue": {"hall_id": "own-hall"}} if role == "venue" else {})}
    assert "artist_hours" not in result
    assert "honorarium_rub" not in result
    assert "profile_id" not in result
    assert "tariff_id" not in result
    assert "public_package" not in result
    assert "stored_digest" not in result
    assert "stored_revision" not in result
    assert "total" not in result


@pytest.mark.parametrize("role", ["artist", "venue"])
@pytest.mark.parametrize("changes", [
    {"public_eligible": False}, {"public_eligible": None}, {"public_eligible": 1},
    {"stored_digest": None}, {"stored_digest": ""}, {"stored_digest": "0" * 64},
    {"stored_revision": None}, {"stored_revision": ""}, {"stored_revision": "invalid"},
    {"stored_revision": "00000000-0000-0000-0000-000000000000"},
    {"stored_revision": "00000000-0000-1000-8000-000000000000"},
    {"profile_id": "profile-two"}, {"tariff_id": "tariff-two"},
    {"title": "Другая цена"}, {"honorarium_rub": 100000}, {"honorarium_rub": 0},
    {"honorarium_rub": True}, {"raw": None}, {"raw": "{}"}, {"raw": "not-json"},
    {"raw": '{"version":2,"duration_minutes":45}'},
    {"raw": '{"version":1,"duration_minutes":45,"private_contact":"secret"}'},
    {"raw": '{"version":1,"duration_minutes":45,"duration_minutes":45}'},
])
def test_unapproved_incompatible_or_stale_snapshot_is_unknown(role, changes):
    assert project_published_tariff_package(**{**_context(role), **changes}) is None


@pytest.mark.parametrize("role", ["artist", "venue"])
def test_price_or_package_change_then_no_consent_cannot_republish(role):
    context = _context(role)
    changed = deepcopy(PACKAGE)
    changed["items"][0]["quantity"] = 3
    if role == "venue":
        changed["venue"] = {"hall_id": "own-hall"}
    raw = serialize_public_package(changed, role=role)
    assert project_published_tariff_package(**{**context, "raw": raw}) is None
    # Atomic invalidation rotates revision and clears digest. Reverted bytes
    # are not sufficient to opt back in.
    assert project_published_tariff_package(**{
        **context, "stored_digest": None, "stored_revision": str(uuid4()),
    }) is None


def test_artist_role_and_hours_are_bound_but_not_inferred():
    context = _context("artist")
    assert project_published_tariff_package(**{**context, "artist_hours": 3}) is None
    assert project_published_tariff_package(**{**context, "artist_hours": None}) is None
    assert project_published_tariff_package(**{**context, "role": "other"}) is None
    assert project_published_tariff_package(**{
        **context, "role": "venue", "artist_hours": None,
        "venue_source_type": "owner_submission",
        "venue_listing_origin": "owner", "venue_availability_mode": "owner",
        "venue_is_claimed": True, "venue_public_hall_ids": set(),
    }) is None
    raw_without_duration = _context("artist", package={"version": 1, "tariff_unit": "set"})
    assert project_published_tariff_package(**raw_without_duration) == {"version": 1, "tariff_unit": "set"}


@pytest.mark.parametrize("changes", [
    {"venue_listing_origin": "open_data"}, {"venue_listing_origin": "seed"}, {"venue_listing_origin": None},
    {"venue_availability_mode": "research"}, {"venue_availability_mode": "synthetic"},
    {"venue_availability_mode": None}, {"venue_is_claimed": False},
    {"venue_is_claimed": 1}, {"venue_is_claimed": None},
    {"venue_public_hall_ids": None}, {"venue_public_hall_ids": set()},
    {"venue_public_hall_ids": {"another-hall"}}, {"venue_public_hall_ids": "own-hall"},
    {"venue_public_hall_ids": ["own-hall"]},
])
def test_venue_requires_current_owner_backing_and_exact_public_hall(changes):
    assert project_published_tariff_package(**{**_context("venue"), **changes}) is None


def test_venue_without_declared_hall_may_return_verified_package_only():
    context = _context("venue", package=PACKAGE)
    assert project_published_tariff_package(**{**context, "venue_public_hall_ids": set()}) == PACKAGE
    assert project_published_tariff_package(**{**context, "venue_public_hall_ids": None}) is None


@pytest.mark.parametrize("role", ["artist", "venue"])
@pytest.mark.parametrize("package", [
    {"version": 1}, {"version": 1, "items": []},
    {"version": 1, "duration_minutes": None},
])
def test_empty_declaration_is_not_publishable_even_with_revision(role, package):
    context = _context(role, package=package)
    assert context["stored_digest"] is None
    assert project_published_tariff_package(**context) is None

@pytest.mark.parametrize("source_type", [None, "", "automated_import", "research", "synthetic", "unknown"])
def test_owner_mode_alone_cannot_substitute_for_owner_submitted_provenance(source_type):
    context = _context("venue")
    assert context["venue_listing_origin"] == context["venue_availability_mode"] == "owner"
    assert context["venue_is_claimed"] is True
    assert project_published_tariff_package(**{**context, "venue_source_type": source_type}) is None


def test_venue_source_provenance_is_not_inferred_and_artist_is_unaffected():
    context = _context("venue")
    del context["venue_source_type"]
    assert project_published_tariff_package(**context) is None
    assert project_published_tariff_package(**{
        **_context("artist"), "venue_source_type": "automated_import",
    }) == PACKAGE
