"""Disabled-by-default private, read-only event build preview."""

import re
import threading
import time
from contextlib import contextmanager
from datetime import timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    field_validator,
    model_validator,
)
from sqlalchemy import event, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from booker_api.config import event_build_preview_allowed
from booker_api.db import get_db
from booker_api.event_build_candidates import EnumerationLimitExceeded
from booker_api.event_build_discovery import (
    ARTIST_CATEGORY_CODES,
    DiscoveryContext,
    discover_public_pools,
    evaluate_public_candidates,
)
from booker_api.event_build_http_guard import PREVIEW_PATH
from booker_api.event_build_preview import PinnedItem, RankRequest, rank_plans
from booker_api.models import Organization, User
from booker_api.rate_limit import RateLimiter
from booker_api.security import authenticate_token, bearer, membership, now

router = APIRouter()
preview_global_limiter = RateLimiter(20, 60)
preview_user_limiter = RateLimiter(5, 60)
_preview_slot = threading.BoundedSemaphore(1)
MAX_SQL_STATEMENTS = 300
SQL_DEADLINE_SECONDS = 2.0
Timestamp = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:[0-5]\d)")

Opaque = Annotated[str, Field(strict=True, min_length=1, max_length=64, pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]*$")]
Positive = Annotated[int, Field(strict=True, gt=0, le=2_147_483_647)]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PinInput(StrictModel):
    resource_id: Opaque
    hall_id: Opaque | None = None


class RoleInput(StrictModel):
    slot: Opaque
    resource_type: Literal["artist", "venue"]
    category: Opaque | None = None
    required: StrictBool
    pin: PinInput | None = None

    @model_validator(mode="after")
    def check_role(self):
        if self.resource_type == "artist":
            if self.category not in ARTIST_CATEGORY_CODES or (self.pin and self.pin.hall_id):
                raise ValueError("Invalid artist category or exact pin")
        elif self.category is not None or (self.pin and self.pin.hall_id is None):
            raise ValueError("Venue pin needs an exact hall")
        return self


class EquipmentInput(StrictModel):
    code: Annotated[str, Field(strict=True, min_length=1, max_length=64, pattern=r"^[a-z0-9][a-z0-9_-]*$")]
    quantity: Positive


class PreviewInput(StrictModel):
    city: Annotated[str, Field(strict=True, min_length=1, max_length=128)]
    starts_at: AwareDatetime
    ends_at: AwareDatetime
    guest_count: Positive
    budget_rub: Positive
    roles: Annotated[list[RoleInput], Field(min_length=1, max_length=4)]
    requires_assembly: StrictBool = False
    requires_equipment: StrictBool = False
    equipment_requirements: Annotated[list[EquipmentInput], Field(max_length=16)] | None = None

    @field_validator("starts_at", "ends_at", mode="before")
    @classmethod
    def explicit_timestamp(cls, value):
        if type(value) is not str or not Timestamp.fullmatch(value) or value.endswith("-00:00"):
            raise ValueError("Explicit RFC3339 timezone required")
        return value

    @model_validator(mode="after")
    def check_context(self):
        if (
            self.city.strip() != self.city
            or not now() < self.starts_at.astimezone(timezone.utc) < self.ends_at.astimezone(timezone.utc)
            or not any(r.required for r in self.roles)
            or len({r.slot for r in self.roles}) != len(self.roles)
            or sum(r.resource_type == "venue" for r in self.roles) > 1
            or sum(r.resource_type == "artist" for r in self.roles) > 3
            or (self.equipment_requirements and not self.requires_equipment)
            or (self.equipment_requirements and len({r.code for r in self.equipment_requirements})
                != len(self.equipment_requirements))
        ):
            raise ValueError("Invalid event preview context")
        return self

    def trusted_contexts(self):
        request = RankRequest(
            required_slots=tuple(r.slot for r in self.roles if r.required),
            optional_slots=tuple(r.slot for r in self.roles if not r.required),
            pins=tuple(PinnedItem(r.slot, r.resource_type, r.pin.resource_id, r.pin.hall_id)
                       for r in self.roles if r.pin),
            budget_rub=self.budget_rub,
            slot_types=tuple((r.slot, r.resource_type) for r in self.roles),
        )
        context = DiscoveryContext(
            city=self.city, starts_at=self.starts_at, ends_at=self.ends_at,
            guest_count=self.guest_count,
            artist_categories=tuple((r.slot, r.category) for r in self.roles if r.resource_type == "artist"),
            requires_assembly=self.requires_assembly, requires_equipment=self.requires_equipment,
            equipment_requirements=(
                None if self.equipment_requirements is None else
                tuple((r.code, r.quantity) for r in self.equipment_requirements)
            ),
        )
        return request, context


class PreviewBudgetExceeded(RuntimeError):
    pass


@contextmanager
def _read_budget(db: Session):
    if db.new or db.dirty or db.deleted:
        raise PreviewBudgetExceeded("Unsafe read context")
    connection = db.connection()
    deadline = time.monotonic() + SQL_DEADLINE_SECONDS
    statements = 0

    def check(conn, cursor, statement, params, execution_context, executemany):
        nonlocal statements
        statements += 1
        if statements > MAX_SQL_STATEMENTS or time.monotonic() >= deadline:
            raise PreviewBudgetExceeded("Preview budget exceeded")
        compiled = getattr(execution_context, "compiled", None)
        statement_model = getattr(compiled, "statement", None)
        if (
            executemany or not getattr(statement_model, "is_select", False)
            or not statement.lstrip().upper().startswith(("SELECT", "WITH"))
        ):
            raise PreviewBudgetExceeded("Preview accepts read statements only")

    raw_sqlite = None
    previous_query_only = None
    if connection.dialect.name == "postgresql":
        # Before any query: transaction-local controls, no persistent change.
        connection.execute(text("SET TRANSACTION READ ONLY"))
        connection.execute(text("SET LOCAL statement_timeout = '2000ms'"))
    elif connection.dialect.name == "sqlite":
        raw_sqlite = connection.connection.driver_connection
        previous_query_only = raw_sqlite.execute("PRAGMA query_only").fetchone()[0]
        raw_sqlite.execute("PRAGMA query_only=ON")
        raw_sqlite.set_progress_handler(lambda: int(time.monotonic() >= deadline), 1000)
    else:
        raise PreviewBudgetExceeded("Unsupported read budget backend")
    event.listen(connection, "before_cursor_execute", check)
    try:
        yield
        if time.monotonic() >= deadline:
            raise PreviewBudgetExceeded("Preview budget exceeded")
    finally:
        event.remove(connection, "before_cursor_execute", check)
        if raw_sqlite is not None:
            raw_sqlite.set_progress_handler(None, 0)
            if not previous_query_only:
                raw_sqlite.execute("PRAGMA query_only=OFF")


def _require_customer(
    db: Session, creds: HTTPAuthorizationCredentials | None, org_id: str | None,
) -> User:
    if creds is None or len(creds.credentials) > 256:
        raise HTTPException(401, "Нужна авторизация")
    user, _session = authenticate_token(db, creds.credentials, cleanup_expired=False)
    if user.is_support_operator and not user.is_platform_admin:
        raise HTTPException(403, "Нет доступа к предпросмотру")
    if not org_id or org_id != user.active_organization_id:
        raise HTTPException(409, "Выберите активное пространство заказчика")
    org = db.get(Organization, org_id)
    member = membership(db, user.id, org_id)
    if org is None or org.kind != "customer" or member is None or member.role not in {"owner", "admin", "manager"}:
        raise HTTPException(403, "Нет доступа к предпросмотру")
    return user


PREVIEW_NOTE = "Предварительный подбор. Итоговую цену и возможность бронирования подтвердят участники."


def _incomplete():
    return {"status": "incomplete", "variants": [], "note": PREVIEW_NOTE}


@router.post(PREVIEW_PATH, include_in_schema=False)
def preview(
    body: PreviewInput,
    db: Session = Depends(get_db),
    creds: HTTPAuthorizationCredentials | None = Depends(bearer),
    x_booker_org: str | None = Header(default=None, alias="X-Booker-Org"),
):
    if not event_build_preview_allowed():
        raise HTTPException(404, "Предпросмотр недоступен")
    preview_global_limiter.check("event-build-preview:global")
    if not _preview_slot.acquire(blocking=False):
        raise HTTPException(429, "Предпросмотр занят. Попробуйте позже.", headers={"Retry-After": "1"})
    authorized = False
    try:
        with _read_budget(db):
            user = _require_customer(db, creds, x_booker_org)
            authorized = True
            preview_user_limiter.check(f"event-build-preview:user:{user.id}")
            try:
                rank_request, context = body.trusted_contexts()
            except ValueError as exc:
                raise HTTPException(422, "Некорректный состав запроса") from exc
            discovery = discover_public_pools(db, rank_request, context)
            evaluated = evaluate_public_candidates(db, rank_request, context, discovery)
            variants = rank_plans(rank_request, evaluated.candidates)
            # Recheck real membership and exact active scope before returning
            # anything. Never rely on cached identity-map rows after discovery.
            db.expire_all()
            _require_customer(db, creds, x_booker_org)
            # Do not expose a raw prefilter count/cap: all unpinned bounded
            # discovery is conservatively incomplete, even on a small catalog.
            complete = evaluated.complete and len(rank_request.pins) == len(rank_request.slot_types)
            status = "incomplete" if not complete else "preview" if variants else "insufficient_data"
            return {
                "status": status,
                "note": PREVIEW_NOTE,
                "variants": [{
                    "tier": variant.tier,
                    "compatibility": variant.compatibility,
                    "known_floor_rub": variant.known_floor_rub,
                    "unknown_cost_count": variant.unknown_cost_count,
                    "items": [{
                        "slot": item.slot, "resource_type": item.resource_type,
                        "resource_id": item.resource_id, "hall_id": item.hall_id,
                        "from_rub": item.from_rub,
                    } for item in variant.items],
                } for variant in variants],
            }
    except (EnumerationLimitExceeded, PreviewBudgetExceeded):
        if authorized:
            return _incomplete()
        raise HTTPException(503, "Предпросмотр временно недоступен") from None
    except SQLAlchemyError as exc:
        # Statement deadlines are incomplete, not evidence that no suppliers exist.
        original = getattr(exc, "orig", None)
        if authorized and (
            getattr(original, "sqlstate", None) == "57014"
            or getattr(original, "sqlite_errorcode", None) == 9  # SQLITE_INTERRUPT
        ):
            return _incomplete()
        raise HTTPException(503, "Предпросмотр временно недоступен") from None
    except ValueError:
        # No raw input/conflicting evidence diagnostics in response.
        raise HTTPException(503, "Предпросмотр временно недоступен") from None
    finally:
        _preview_slot.release()
