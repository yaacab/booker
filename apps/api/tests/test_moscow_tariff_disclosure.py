"""An importer price change cannot resurrect a previously reviewed package."""

from uuid import UUID, uuid4

import pytest
from sqlalchemy.orm import Session

from booker_api import seed_venues_moscow
from booker_api.models import Venue, VenueTariff
from booker_api.tariff_package_disclosure import tariff_package_disclosure_digest

PACKAGE = '{"version":1,"duration_minutes":120}'


def _payload(monkeypatch):
    row = {
        "name": "Synthetic tariff import venue",
        "source_url": "https://example.invalid/venue",
        "tariff_from_rub": 90000,
        "sources": [{"field_name": "price", "source_url": "https://example.invalid/price"}],
    }
    monkeypatch.setattr(seed_venues_moscow, "_load_payload", lambda: {
        "version": 9101, "batch_id": "synthetic-tariff-consent", "venues": [row],
    })
    return row


def _digest(tariff):
    return tariff_package_disclosure_digest(
        PACKAGE, role="venue", profile_id=tariff.venue_id, tariff_id=tariff.id,
        title=tariff.title, honorarium_rub=tariff.honorarium_rub,
    )


def _assert_rotated(tariff, previous_revision):
    assert tariff.package_disclosure_sha256 is None
    assert tariff.package_disclosure_revision != previous_revision
    assert UUID(tariff.package_disclosure_revision).version == 4
    assert tariff.public_package_json == PACKAGE


@pytest.mark.parametrize("disclosed", [True, False])
def test_import_price_change_and_revert_invalidate_review_but_noop_preserves(engine, monkeypatch, disclosed):
    row = _payload(monkeypatch)
    with Session(engine, autoflush=False) as db:
        first = seed_venues_moscow.import_moscow_venues(db)
        assert first["created_venues"] == 1 and first["with_prices"] == 1
        tariff = db.query(VenueTariff).one()
        assert tariff.package_disclosure_sha256 is None
        assert tariff.package_disclosure_revision is None
        assert tariff.title == "Аренда (ориентир)" and tariff.honorarium_rub == 90000
        tariff_id = tariff.id
        original_digest = _digest(tariff)
        assert original_digest
        original_revision = str(uuid4()) if disclosed else None
        stored_digest = original_digest if disclosed else None
        tariff.public_package_json = PACKAGE
        tariff.package_disclosure_sha256 = stored_digest
        tariff.package_disclosure_revision = original_revision
        db.commit()

        second = seed_venues_moscow.import_moscow_venues(db)
        tariff = db.get(VenueTariff, tariff_id)
        assert second["updated_venues"] == 1 and second["with_prices"] == 1
        assert tariff.package_disclosure_sha256 == stored_digest
        assert tariff.package_disclosure_revision == original_revision

        row["tariff_from_rub"] = 110000
        seed_venues_moscow.import_moscow_venues(db)
        tariff = db.get(VenueTariff, tariff_id)
        assert tariff.honorarium_rub == 110000
        _assert_rotated(tariff, original_revision)
        changed_revision = tariff.package_disclosure_revision

        row["tariff_from_rub"] = 90000
        result = seed_venues_moscow.import_moscow_venues(db)
        tariff = db.get(VenueTariff, tariff_id)
        assert result["with_prices"] == 1 and result["slots_created"] == 0
        assert tariff.honorarium_rub == 90000
        assert _digest(tariff) == original_digest
        _assert_rotated(tariff, changed_revision)
        assert tariff.package_disclosure_revision != original_revision
        assert db.query(VenueTariff).count() == 1
        assert db.query(Venue).one().availability_mode == "research"


def test_import_price_change_clears_consent_even_when_loaded_null(engine, monkeypatch):
    row = _payload(monkeypatch)
    with Session(engine, autoflush=False, expire_on_commit=False) as importer:
        seed_venues_moscow.import_moscow_venues(importer)
        stale = importer.query(VenueTariff).one()
        stale.public_package_json = PACKAGE
        importer.commit()
        assert stale.package_disclosure_sha256 is None

        # A separately committed disclosure is not present in the importer's
        # identity map. Invalidation must still write SQL NULL, not omit it.
        latest_revision = str(uuid4())
        with Session(engine) as consent:
            current = consent.get(VenueTariff, stale.id)
            current.package_disclosure_sha256 = _digest(current)
            assert current.package_disclosure_sha256
            current.package_disclosure_revision = latest_revision
            consent.commit()
        assert stale.package_disclosure_sha256 is None

        row["tariff_from_rub"] = 110000
        seed_venues_moscow.import_moscow_venues(importer)
        with Session(engine) as verify:
            current = verify.get(VenueTariff, stale.id)
            assert current.honorarium_rub == 110000
            _assert_rotated(current, latest_revision)
