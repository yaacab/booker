"""Pure binding for future explicit disclosure; never grants publication."""

import hashlib
import json
import re

import pytest

VALUES = {
    "role": "artist",
    "profile_id": "artist-fixture",
    "tariff_id": "tariff-fixture",
    "title": "Вечер",
    "honorarium_rub": 150000,
    "artist_hours": 2,
}
PACKAGE = {
    "version": 1,
    "tariff_unit": "event",
    "items": [{"category": "sound", "label": "Микшер", "fulfilment": "included"}],
}
RAW = json.dumps(PACKAGE, ensure_ascii=False)


def _module():
    from booker_api import tariff_package_disclosure

    return tariff_package_disclosure


def _digest(raw=RAW, **overrides):
    return _module().tariff_package_disclosure_digest(raw, **{**VALUES, **overrides})


def test_digest_is_exact_domain_separated_utf8_binding_not_raw_content():
    digest = _digest()
    expected_payload = {
        "domain": "booker.tariff-package-disclosure.v1",
        **VALUES,
        "package": PACKAGE,
    }
    expected = hashlib.sha256(
        json.dumps(
            expected_payload,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")
    ).hexdigest()
    assert digest == expected
    assert re.fullmatch(r"[0-9a-f]{64}", digest)
    assert "Микшер" not in digest and "Вечер" not in digest


def test_object_order_and_optional_null_are_canonical_but_exact_text_is_bound():
    reordered = {
        "items": [{"fulfilment": "included", "label": "Микшер", "category": "sound", "note": None}],
        "version": 1,
        "tariff_unit": "event",
        "duration_minutes": None,
        "artist": None,
    }
    assert _digest(json.dumps(reordered, ensure_ascii=False)) == _digest()
    assert _digest(title="Вечер ") != _digest()
    assert _digest(json.dumps({**PACKAGE, "duration_minutes": 180})) != _digest()


@pytest.mark.parametrize(
    "changes",
    [
        {"profile_id": "other-profile"},
        {"tariff_id": "other-tariff"},
        {"title": "День"},
        {"honorarium_rub": 150001},
        {"artist_hours": 3},
        {"role": "venue", "artist_hours": None},
    ],
)
def test_each_identity_or_tariff_fact_changes_digest(changes):
    baseline = _digest()
    changed = _digest(**changes)
    assert changed is not None and changed != baseline


def test_venue_hall_and_item_order_are_bound_without_assuming_ownership():
    venue = {"role": "venue", "artist_hours": None}
    package = {**PACKAGE, "venue": {"hall_id": "hall-a", "guest_limit": 80}}
    original = _digest(json.dumps(package), **venue)
    assert original is not None
    assert (
        _digest(json.dumps({**package, "venue": {"hall_id": "hall-b", "guest_limit": 80}}), **venue)
        != original
    )
    items = PACKAGE["items"] + [{"category": "light", "label": "Свет", "fulfilment": "paid_extra"}]
    first = _digest(json.dumps({**PACKAGE, "items": items}))
    second = _digest(json.dumps({**PACKAGE, "items": list(reversed(items))}))
    assert first is not None and second is not None and first != second


@pytest.mark.parametrize(
    "raw",
    [
        None,
        "",
        "null",
        "[]",
        "not JSON",
        '{"version":2,"tariff_unit":"day"}',
        '{"version":1,"version":1,"tariff_unit":"hour"}',
        '{"version":1}',
        '{"version":1,"artist":{},"items":[]}',
        '{"version":1,"duration_minutes":null,"items":[],"technical_rider_summary":[]}',
        '{"version":1,"private_notes":"not a public field"}',
        '{"version":1,"duration_minutes":true}',
        '{"version":1,"venue":{"hall_id":"hall-a"}}',
        b'{"version":1,"tariff_unit":"day"}',
    ],
)
def test_missing_empty_malformed_or_wrong_role_package_never_gets_digest(raw):
    assert _digest(raw) is None


@pytest.mark.parametrize(
    "changes",
    [
        {"role": "service"},
        {"profile_id": ""},
        {"profile_id": " "},
        {"profile_id": "x" * 37},
        {"tariff_id": None},
        {"tariff_id": " "},
        {"title": ""},
        {"title": "  "},
        {"title": 10},
        {"title": "x" * 256},
        {"title": "\ud800"},
        {"honorarium_rub": True},
        {"honorarium_rub": 0},
        {"honorarium_rub": -1},
        {"honorarium_rub": "150000"},
        {"honorarium_rub": 2**31},
        {"artist_hours": None},
        {"artist_hours": False},
        {"artist_hours": 0},
        {"artist_hours": 25},
        {"artist_hours": "2"},
        {"role": "venue", "artist_hours": 2},
    ],
)
def test_invalid_identity_or_stored_price_has_no_digest(changes):
    assert _digest(**changes) is None


def test_only_valid_exact_lowercase_digests_match():
    matches = _module().matches_tariff_package_disclosure
    digest = _digest()
    assert matches(digest, digest)
    assert not matches(digest, _digest(honorarium_rub=1))
    for invalid in (
        None,
        "",
        "0" * 63,
        "0" * 65,
        "g" * 64,
        "Я" * 64,
        digest.upper(),
        digest + " ",
        digest.encode(),
        1,
    ):
        assert not matches(invalid, digest)
        assert not matches(digest, invalid)
        assert not matches(invalid, invalid)
