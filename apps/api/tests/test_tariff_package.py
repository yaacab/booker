"""Pure public tariff-package contract; nothing reads real supplier data."""

import json

import pytest


def _module():
    from booker_api import tariff_package

    return tariff_package


def test_optional_unknowns_and_pricing_unit_are_distinct_from_duration():
    package = _module()
    assert package.serialize_public_package(None, role="artist") is None
    assert package.read_public_package(None, role="venue") is None
    raw = package.serialize_public_package(
        {"version": 1, "tariff_unit": "event", "duration_minutes": None},
        role="artist",
    )
    assert raw == '{"tariff_unit":"event","version":1}'
    assert package.read_public_package(raw, role="artist") == {"version": 1, "tariff_unit": "event"}
    assert package.read_public_package('{"version":1}', role="venue") == {"version": 1}


def test_canonical_artist_package_preserves_explicit_contents_and_separate_riders():
    package = _module()
    value = {
        "version": 1,
        "duration_minutes": 120,
        "tariff_unit": "set",
        "artist": {"performers": 2, "sets": 1, "setup_minutes": 45},
        "items": [
            {"category": "sound", "label": "  Микшер  ", "fulfilment": "included", "quantity": 1},
            {
                "category": "light",
                "label": "Свет",
                "fulfilment": "paid_extra",
                "extra_amount_rub": 5000,
                "basis": "за комплект",
            },
            {"category": "travel", "label": "Выезд", "fulfilment": "on_request"},
        ],
        "technical_rider_summary": [
            {"category": "equipment", "label": "Розетка", "fulfilment": "customer_provides"},
        ],
        "hospitality_rider_summary": [
            {
                "category": "hospitality",
                "label": "Место для переодевания",
                "fulfilment": "customer_provides",
                "note": "Обсудить на площадке",
            },
        ],
    }
    raw = package.serialize_public_package(value, role="artist")
    canonical = package.read_public_package(raw, role="artist")
    assert canonical["items"][0]["label"] == "Микшер"
    assert canonical["items"][1]["extra_amount_rub"] == 5000
    assert canonical["items"][2] == value["items"][2]
    assert canonical["artist"] == value["artist"]
    assert canonical["technical_rider_summary"] == value["technical_rider_summary"]
    assert canonical["hospitality_rider_summary"] == value["hospitality_rider_summary"]
    assert canonical["tariff_unit"] == "set" and canonical["duration_minutes"] == 120
    assert raw == json.dumps(canonical, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    assert raw == package.serialize_public_package(
        dict(reversed(list(value.items()))), role="artist"
    )
    assert raw == package.serialize_public_package(canonical, role="artist")


def test_venue_specific_fields_only_declare_values_not_hall_ownership():
    package = _module()
    value = {
        "version": 1,
        "venue": {
            "hall_id": "hall-fixture",
            "guest_limit": 80,
            "rental_minutes": 300,
            "access_minutes": 60,
        },
        "items": [{"category": "cleaning", "label": "Уборка", "fulfilment": "included"}],
    }
    raw = package.serialize_public_package(value, role="venue")
    assert package.read_public_package(raw, role="venue") == value
    assert package.read_public_package(raw, role="artist") is None


@pytest.mark.parametrize(
    "value, role",
    [
        ({}, "artist"),
        ({"version": True}, "artist"),
        ({"version": 1.0}, "artist"),
        ({"version": "1"}, "artist"),
        ({"version": 2}, "artist"),
        ({"version": 1, "private_notes": "never copy"}, "artist"),
        ({"version": 1, "tariff_unit": "month"}, "artist"),
        ({"version": 1, "duration_minutes": True}, "artist"),
        ({"version": 1, "duration_minutes": "120"}, "artist"),
        ({"version": 1, "duration_minutes": 0}, "artist"),
        ({"version": 1, "duration_minutes": 2**31}, "artist"),
        ({"version": 1, "artist": {"performers": 0}}, "artist"),
        ({"version": 1, "artist": {"sets": 1.5}}, "artist"),
        ({"version": 1, "artist": {"performers": 2}}, "venue"),
        ({"version": 1, "venue": {"guest_limit": 80}}, "artist"),
        ({"version": 1, "artist": {}, "venue": {}}, "venue"),
        ({"version": 1, "venue": {"hall_id": " "}}, "venue"),
        ({"version": 1, "venue": {"hall_id": "x" * 37}}, "venue"),
        ({"version": 1, "venue": {"guest_limit": -1}}, "venue"),
        (
            {
                "version": 1,
                "items": [{"category": "other", "label": "  ", "fulfilment": "included"}],
            },
            "artist",
        ),
        (
            {
                "version": 1,
                "items": [{"category": "unknown", "label": "Микшер", "fulfilment": "included"}],
            },
            "artist",
        ),
        (
            {
                "version": 1,
                "items": [{"category": "sound", "label": "Микшер", "fulfilment": "unknown"}],
            },
            "artist",
        ),
        (
            {
                "version": 1,
                "items": [
                    {
                        "category": "sound",
                        "label": "Микшер",
                        "fulfilment": "included",
                        "quantity": False,
                    }
                ],
            },
            "artist",
        ),
        (
            {
                "version": 1,
                "items": [
                    {
                        "category": "sound",
                        "label": "Микшер",
                        "fulfilment": "included",
                        "extra_amount_rub": 1,
                        "basis": "за штуку",
                    }
                ],
            },
            "artist",
        ),
        (
            {
                "version": 1,
                "items": [
                    {
                        "category": "sound",
                        "label": "Микшер",
                        "fulfilment": "paid_extra",
                        "extra_amount_rub": 1,
                    }
                ],
            },
            "artist",
        ),
        (
            {
                "version": 1,
                "items": [
                    {
                        "category": "sound",
                        "label": "Микшер",
                        "fulfilment": "paid_extra",
                        "extra_amount_rub": 0,
                        "basis": "за штуку",
                    }
                ],
            },
            "artist",
        ),
        (
            {
                "version": 1,
                "items": [
                    {
                        "category": "sound",
                        "label": "Микшер",
                        "fulfilment": "paid_extra",
                        "extra_amount_rub": 1,
                        "basis": " ",
                    }
                ],
            },
            "artist",
        ),
        (
            {
                "version": 1,
                "items": [
                    {
                        "category": "sound",
                        "label": "Микшер",
                        "fulfilment": "included",
                        "private_url": "ignored?",
                    }
                ],
            },
            "artist",
        ),
        (
            {
                "version": 1,
                "technical_rider_summary": [
                    {
                        "category": "sound",
                        "label": "Микшер",
                        "fulfilment": "included",
                        "note": "x" * 501,
                    }
                ],
            },
            "artist",
        ),
        ({"version": 1}, "service"),
    ],
)
def test_invalid_packages_are_rejected_on_write_and_fail_closed_on_read(value, role):
    package = _module()
    with pytest.raises(ValueError):
        package.serialize_public_package(value, role=role)
    assert package.read_public_package(json.dumps(value), role=role) is None


@pytest.mark.parametrize(
    "list_key", ["items", "technical_rider_summary", "hospitality_rider_summary"]
)
def test_duplicate_conflicting_items_and_list_length_are_rejected(list_key):
    package = _module()
    item = {"category": "sound", "label": "DJ   пульт", "fulfilment": "included"}
    duplicate = {"category": "sound", "label": "dj пульт", "fulfilment": "customer_provides"}
    for rows in ([item, duplicate], [{**item, "label": str(n)} for n in range(31)]):
        value = {"version": 1, list_key: rows}
        with pytest.raises(ValueError):
            package.serialize_public_package(value, role="artist")
        assert package.read_public_package(json.dumps(value), role="artist") is None


def test_size_limit_is_utf8_bytes_and_unknown_read_is_never_raw():
    package = _module()
    value = {
        "version": 1,
        "items": [
            {"category": "sound", "label": str(n), "fulfilment": "included", "note": "я" * 500}
            for n in range(25)
        ],
    }
    with pytest.raises(ValueError):
        package.serialize_public_package(value, role="artist")
    raw = json.dumps(value, ensure_ascii=False)
    assert len(raw) < 16384 < len(raw.encode("utf-8"))
    assert package.read_public_package(raw, role="artist") is None


@pytest.mark.parametrize(
    "raw",
    [
        "",
        "not json",
        "[]",
        "null",
        "true",
        "{}",
        '{"version":1,"version":2}',
        '{"version":1,"items":[{"category":"sound","label":"x","label":"y","fulfilment":"included"}]}',
        '{"version":1,"duration_minutes":NaN}',
        '{"version":1,"items": [',
        "\ud800",
        b'{"version":1}',
        123,
    ],
)
def test_malformed_stored_package_returns_unknown(raw):
    assert _module().read_public_package(raw, role="artist") is None


@pytest.mark.parametrize("value", [[], "{}", 12, True])
def test_write_requires_object_not_json_string_or_other_type(value):
    with pytest.raises(TypeError):
        _module().serialize_public_package(value, role="artist")


def test_paid_extra_without_amount_discloses_no_invented_price():
    package = _module()
    value = {
        "version": 1,
        "items": [
            {"category": "light", "label": "Дополнительное освещение", "fulfilment": "paid_extra"},
        ],
    }
    raw = package.serialize_public_package(value, role="artist")
    assert package.read_public_package(raw, role="artist") == value
