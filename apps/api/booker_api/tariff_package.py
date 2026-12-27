"""Optional public tariff package v1. Pure validation, no profile/offer lookups.

The caller must verify the supplier's authority, explicit public disclosure and
any referenced hall's venue membership. Free-text limits do not prove absence
of private information. This module does not determine prices or availability.
"""

import json
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

MAX_PACKAGE_BYTES = 16 * 1024
MAX_ITEMS_PER_LIST = 30
PositiveInt = Annotated[int, Field(gt=0, le=2_147_483_647)]
PackageRole = Literal["artist", "venue"]
Category = Literal[
    "sound",
    "light",
    "equipment",
    "setup",
    "travel",
    "catering",
    "hospitality",
    "cleaning",
    "security",
    "other",
]
Fulfilment = Literal["included", "customer_provides", "paid_extra", "on_request"]


class _PublicPackageModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)


class PackageItem(_PublicPackageModel):
    category: Category
    label: str = Field(min_length=1, max_length=120)
    fulfilment: Fulfilment
    quantity: PositiveInt | None = None
    basis: str | None = Field(default=None, min_length=1, max_length=64)
    note: str | None = Field(default=None, min_length=1, max_length=500)
    extra_amount_rub: PositiveInt | None = None

    @model_validator(mode="after")
    def extra_price_requires_explicit_basis(self):
        if self.extra_amount_rub is not None and (
            self.fulfilment != "paid_extra" or self.basis is None
        ):
            raise ValueError("Доплата требует явного основания и статуса paid_extra")
        return self


class ArtistPackageDetails(_PublicPackageModel):
    performers: PositiveInt | None = None
    sets: PositiveInt | None = None
    setup_minutes: PositiveInt | None = None


class VenuePackageDetails(_PublicPackageModel):
    hall_id: str | None = Field(default=None, min_length=1, max_length=36)
    guest_limit: PositiveInt | None = None
    rental_minutes: PositiveInt | None = None
    access_minutes: PositiveInt | None = None


class PublicTariffPackage(_PublicPackageModel):
    version: int = Field(ge=1, le=1)
    tariff_unit: Literal["hour", "set", "event", "day"] | None = None
    duration_minutes: PositiveInt | None = None
    artist: ArtistPackageDetails | None = None
    venue: VenuePackageDetails | None = None
    items: list[PackageItem] | None = Field(default=None, max_length=MAX_ITEMS_PER_LIST)
    technical_rider_summary: list[PackageItem] | None = Field(
        default=None, max_length=MAX_ITEMS_PER_LIST
    )
    hospitality_rider_summary: list[PackageItem] | None = Field(
        default=None, max_length=MAX_ITEMS_PER_LIST
    )

    @model_validator(mode="after")
    def distinct_items(self):
        if self.artist is not None and self.venue is not None:
            raise ValueError("Нельзя смешивать данные артиста и площадки")
        for rows in (self.items, self.technical_rider_summary, self.hospitality_rider_summary):
            seen: set[tuple[str, str]] = set()
            for item in rows or []:
                key = (item.category, " ".join(item.label.split()).casefold())
                if key in seen:
                    raise ValueError("Повторяющаяся позиция пакета")
                seen.add(key)
        return self


def serialize_public_package(value: dict | None, *, role: PackageRole) -> str | None:
    """Validate and canonicalize an explicitly supplied value; None clears it."""
    if role not in ("artist", "venue"):
        raise ValueError("Допустимы только артист или площадка")
    if value is None:
        return None
    if not isinstance(value, dict):
        raise TypeError("Пакет должен быть JSON-объектом")
    package = PublicTariffPackage.model_validate(value)
    if (role == "artist" and package.venue is not None) or (
        role == "venue" and package.artist is not None
    ):
        raise ValueError("Тип пакета не соответствует типу тарифа")
    canonical = json.dumps(
        package.model_dump(mode="json", exclude_none=True),
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    )
    if len(canonical.encode("utf-8")) > MAX_PACKAGE_BYTES:
        raise ValueError("Пакет слишком большой")
    return canonical


def _unique_keys(pairs: list[tuple[str, object]]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Повторяющийся ключ пакета")
        result[key] = value
    return result


def read_public_package(raw: str | None, *, role: PackageRole) -> dict | None:
    """Fail closed on malformed, oversized, incompatible or unknown stored values."""
    if not isinstance(raw, str):
        return None
    try:
        if len(raw.encode("utf-8")) > MAX_PACKAGE_BYTES:
            return None
        value = json.loads(raw, object_pairs_hook=_unique_keys)
        canonical = serialize_public_package(value, role=role)
        return json.loads(canonical) if canonical is not None else None
    except (ValueError, TypeError, RecursionError):
        return None
