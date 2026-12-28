"""Unwired private settings persistence. Separate local migration candidate.

The actor ID and approved policy are trusted server inputs, not request fields.
No public/read activity projection or route calls this service.
"""

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Literal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    Engine,
    ForeignKey,
    String,
    exists,
    select,
    text,
    update,
)
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

from booker_api.models import Artist, Organization, TeamMember, Venue
from booker_api.security import audit
from booker_api.supplier_activity_settings import (
    ActivityAuthority,
    ActivityCommand,
    ActivityProfile,
    ActivitySettings,
    ActivityTransition,
    transition_activity_settings,
)

_CONSENT_CHECK = (
    "(enabled = false AND policy_version IS NULL AND collection_started_at IS NULL AND collection_epoch_id IS NULL) "
    "OR (enabled = true AND policy_version IS NOT NULL AND collection_started_at IS NOT NULL "
    "AND collection_epoch_id IS NOT NULL AND revision <> collection_epoch_id)"
)


class ActivitySettingsBase(DeclarativeBase):
    """Migration-only metadata; legacy runtime create_all cannot create tables without triggers."""


class _ConsentFields:
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default=text("false"))
    revision: Mapped[str] = mapped_column(String(36), nullable=False)
    policy_version: Mapped[str | None] = mapped_column(String(128))
    collection_started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    collection_epoch_id: Mapped[str | None] = mapped_column(String(36))


class ArtistActivitySettings(_ConsentFields, ActivitySettingsBase):
    __tablename__ = "artist_activity_settings"
    __table_args__ = (CheckConstraint(_CONSENT_CHECK, name="ck_artist_activity_settings_consent"),)

    profile_id: Mapped[str] = mapped_column(ForeignKey(Artist.__table__.c.id), primary_key=True)
    organization_id: Mapped[str] = mapped_column(ForeignKey(Organization.__table__.c.id), nullable=False)


class VenueActivitySettings(_ConsentFields, ActivitySettingsBase):
    __tablename__ = "venue_activity_settings"
    __table_args__ = (CheckConstraint(_CONSENT_CHECK, name="ck_venue_activity_settings_consent"),)

    profile_id: Mapped[str] = mapped_column(ForeignKey(Venue.__table__.c.id), primary_key=True)
    organization_id: Mapped[str] = mapped_column(ForeignKey(Organization.__table__.c.id), nullable=False)


@dataclass(frozen=True)
class ActivityRead:
    status: Literal["ok", "forbidden", "invalid"]
    state: ActivitySettings | None = None


def _models(scope: ActivityProfile):
    if scope.kind == "artist":
        return Artist, ArtistActivitySettings
    if scope.kind == "venue":
        return Venue, VenueActivitySettings
    return None


def _identity(db: Session, actor_user_id: str, scope: ActivityProfile, parent, *, lock: bool):
    # All mutations lock the parent before membership/settings; parent
    # ownership transfer uses the same parent row and its DB trigger.
    parent_query = select(parent.id).where(
        parent.id == scope.profile_id, parent.organization_id == scope.organization_id,
        exists(select(Organization.id).where(
            Organization.id == scope.organization_id, Organization.kind == scope.kind,
        )),
    )
    member_query = select(TeamMember.role).where(
        TeamMember.user_id == actor_user_id,
        TeamMember.organization_id == scope.organization_id,
        TeamMember.role.in_(("owner", "admin")),
    )
    if lock:
        parent_query = parent_query.with_for_update()
        member_query = member_query.with_for_update()
    if db.execute(parent_query).scalar_one_or_none() is None:
        return None
    return db.execute(member_query).scalar_one_or_none()


def _read_state(db: Session, scope: ActivityProfile, model, *, lock: bool = False):
    query = select(model).where(model.profile_id == scope.profile_id)
    if lock:
        query = query.with_for_update()
    row = db.execute(query).scalar_one_or_none()
    if row is None:
        return ActivitySettings(scope)
    if row.organization_id != scope.organization_id:
        # A trigger should always have reset/transferred this row. Do not
        # return old organization data (or synthesize a fresh consent).
        return None
    instant = row.collection_started_at
    if instant is not None and instant.tzinfo is None and db.bind.dialect.name == "sqlite":
        # SQLite DateTime has no timezone storage; this private writer only
        # writes already-normalized UTC, not client time.
        instant = instant.replace(tzinfo=timezone.utc)
    return ActivitySettings(scope, row.enabled, row.revision, row.policy_version, instant, row.collection_epoch_id)


def read_activity_settings(engine: Engine, actor_user_id: str, scope: ActivityProfile) -> ActivityRead:
    pair = _models(scope)
    if pair is None:
        return ActivityRead("forbidden")
    parent, model = pair
    if engine.dialect.name not in ("sqlite", "postgresql"):
        return ActivityRead("invalid")
    with Session(engine) as db:
        if engine.dialect.name == "sqlite":
            # A consistent read snapshot, including membership and ownership.
            db.execute(text("BEGIN"))
        if _identity(db, actor_user_id, scope, parent, lock=True) is None:
            return ActivityRead("forbidden")
        state = _read_state(db, scope, model, lock=True)
        return ActivityRead("ok", state) if state else ActivityRead("invalid")


def write_activity_settings(
    engine: Engine, actor_user_id: str, scope: ActivityProfile, command: ActivityCommand,
    *, approved_policy_version: str | None, now: datetime,
) -> ActivityTransition:
    pair = _models(scope)
    if pair is None or engine.dialect.name not in ("sqlite", "postgresql"):
        return ActivityTransition("forbidden")
    parent, model = pair
    with Session(engine) as db:
        try:
            if engine.dialect.name == "sqlite":
                # SQLite ignores FOR UPDATE, so acquire the write reservation
                # before reading membership, ownership and the CAS revision.
                db.execute(text("BEGIN IMMEDIATE"))
            role = _identity(db, actor_user_id, scope, parent, lock=True)
            if role is None:
                db.rollback()
                return ActivityTransition("forbidden")
            current = _read_state(db, scope, model, lock=True)
            if current is None:
                db.rollback()
                return ActivityTransition("invalid")
            transition = transition_activity_settings(
                scope, current, ActivityAuthority(scope, role, True), command,
                approved_policy_version=approved_policy_version, now=now,
            )
            state = transition.state
            if transition.status != "applied" or state is None:
                db.rollback()
                return transition

            values = {
                "enabled": state.enabled, "revision": state.revision,
                "policy_version": state.policy_version, "collection_started_at": state.collection_started_at,
                "collection_epoch_id": state.collection_epoch_id,
            }
            if current.revision is None:
                # The locked parent/membership plus unique PK prevent concurrent
                # initial insert or ownership/role change before commit.
                db.add(model(profile_id=scope.profile_id, organization_id=scope.organization_id, **values))
                db.flush()
            else:
                changed = db.execute(update(model).where(
                    model.profile_id == scope.profile_id,
                    model.organization_id == scope.organization_id,
                    model.revision == current.revision,
                    exists(select(parent.id).where(
                        parent.id == scope.profile_id, parent.organization_id == scope.organization_id,
                    )),
                    exists(select(TeamMember.id).where(
                        TeamMember.user_id == actor_user_id,
                        TeamMember.organization_id == scope.organization_id,
                        TeamMember.role.in_(("owner", "admin")),
                    )),
                ).values(**values)).rowcount
                if changed != 1:
                    db.rollback()
                    return ActivityTransition("conflict")
            audit(
                db, actor_user_id=actor_user_id,
                action="activity.settings_enabled" if state.enabled else "activity.settings_disabled",
                entity_type=f"{scope.kind}_activity_settings", entity_id=scope.profile_id,
                payload={"policy_version": state.policy_version} if state.enabled else {},
            )
            db.commit()
            return transition
        except DBAPIError as exc:
            db.rollback()
            # Constraint, deadlock, serialization or SQLite busy are closed
            # conflicts. Do not log sensitive scope/policy values.
            sqlite = getattr(exc.orig, "sqlite_errorcode", None)
            state = getattr(exc.orig, "sqlstate", None)
            if (isinstance(sqlite, int) and sqlite & 0xFF in (5, 6, 19)) or state in {
                "23505", "40001", "40P01", "55P03",
            }:
                return ActivityTransition("conflict")
            raise
