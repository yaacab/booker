"""Prove the draft-only write predicate using two database connections."""

import os

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session

from alembic import command
from booker_api.db import Base, enable_sqlite_foreign_keys
from booker_api.models import AuditLog, Organization, Service, TeamMember, User
from booker_api.routers.services import patch_service
from booker_api.schemas import ServicePatchIn
from tests.postgres_harness import isolated_postgres_schema


def _exercise_publish_race(engine):
    with Session(engine) as db:
        owner = User(email="draft-race@booker.test", full_name="Synthetic")
        org = Organization(name="Synthetic", kind="artist")
        db.add_all([owner, org])
        db.flush()
        db.add(TeamMember(user_id=owner.id, organization_id=org.id, role="owner"))
        row = Service(organization_id=org.id, category_code="dj", title="Original", published=False)
        db.add(row)
        db.commit()
        owner_id, service_id = owner.id, row.id

    published = False

    def publish_before_conditional_update(conn, cursor, statement, params, context, executemany):
        nonlocal published
        if not published and statement.lstrip().upper().startswith("UPDATE SERVICES"):
            published = True
            with Session(engine) as other:
                row = other.get(Service, service_id)
                row.published = True
                other.commit()

    event.listen(engine, "before_cursor_execute", publish_before_conditional_update)
    try:
        with Session(engine) as editor:
            owner = editor.get(User, owner_id)
            with pytest.raises(HTTPException) as denied:
                patch_service(service_id, ServicePatchIn(title="Stale edit"), user=owner, db=editor, draft_only=True)
            assert denied.value.status_code == 409
            editor.rollback()
    finally:
        event.remove(engine, "before_cursor_execute", publish_before_conditional_update)
    assert published
    with Session(engine) as db:
        row = db.get(Service, service_id)
        assert row.published is True
        assert row.title == "Original"
        assert db.query(AuditLog).filter_by(action="service.updated", entity_id=service_id).count() == 0


def test_sqlite_draft_update_cannot_cross_concurrent_publication(tmp_path):
    engine = enable_sqlite_foreign_keys(create_engine(f"sqlite:///{tmp_path/'draft-race.sqlite'}"))
    try:
        Base.metadata.create_all(engine)
        _exercise_publish_race(engine)
    finally:
        engine.dispose()


@pytest.mark.postgres_integration
def test_postgres_draft_update_cannot_cross_concurrent_publication():
    dsn = os.environ.get("TEST_POSTGRES_DSN")
    if not dsn:
        pytest.skip("Dedicated PostgreSQL fixture required")
    if os.environ.get("BOOKER_RUNTIME_ENV") != "test":
        pytest.fail("Isolated test runtime required")
    with isolated_postgres_schema(dsn) as (engine, config, _schema):
        command.upgrade(config, "head")
        _exercise_publish_race(engine)
