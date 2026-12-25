"""Synthetic PostgreSQL dump/restore roundtrip for the isolated CI service."""

from __future__ import annotations

import os
import re
import subprocess
import uuid

import psycopg
import pytest
from alembic.script import ScriptDirectory
from psycopg import sql as psycopg_sql
from sqlalchemy import create_engine, text

from alembic import command
from tests.postgres_harness import isolated_postgres_schema, validate_test_postgres_dsn
from tests.test_postgres_integration import _seed_existing_support

pytestmark = pytest.mark.postgres_integration


def _snapshot(engine, schema: str) -> tuple[str, str, str, str]:
    with engine.connect() as connection:
        revision = connection.execute(
            text(f'SELECT version_num FROM "{schema}".alembic_version')
        ).scalar_one()
        marker = connection.execute(
            text(
                f'SELECT users.email, tickets.subject, tickets.body '
                f'FROM "{schema}".users AS users '
                f'JOIN "{schema}".support_tickets AS tickets '
                "ON tickets.author_user_id = users.id "
                "WHERE users.id = 'pg-user' AND tickets.id = 'pg-ticket'"
            )
        ).one()
    return revision, marker.email, marker.subject, marker.body


def _pg_tool(container_id: str, tool: str, *args: str, archive: bytes | None = None) -> bytes:
    docker = ["docker", "exec"]
    if archive is not None:
        docker.append("-i")
    try:
        return subprocess.run(
            [*docker, container_id, tool, *args],
            input=archive, check=True, capture_output=True, timeout=90,
        ).stdout
    except subprocess.CalledProcessError as exc:
        detail = (exc.stderr or b"")[-2048:].decode("utf-8", errors="replace")
        pytest.fail(f"{tool} exited with {exc.returncode}: {detail}", pytrace=False)


def test_postgres_schema_dump_restore_roundtrip_in_ci_service():
    if os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("GITHUB_JOB") != "postgres-integration":
        pytest.skip("Requires the dedicated GitHub Actions PostgreSQL service")
    dsn = os.environ.get("TEST_POSTGRES_DSN", "")
    container_id = os.environ.get("POSTGRES_SERVICE_CONTAINER_ID", "")
    if not re.fullmatch(r"[0-9a-f]{64}", container_id):
        pytest.fail("Expected the full PostgreSQL CI service container ID")

    url = validate_test_postgres_dsn(dsn)
    if (url.host, url.port, url.username, url.database, url.password) != (
        "127.0.0.1", 5432, "booker_test", "booker_test", "ci-only-pass"
    ):
        pytest.fail("Expected the dedicated PostgreSQL CI fixture DSN")
    target_database = f"booker_restore_test_{uuid.uuid4().hex}"
    target_url = url.set(database=target_database)
    validate_test_postgres_dsn(target_url.render_as_string(hide_password=False))

    with isolated_postgres_schema(dsn) as (source_engine, config, source_schema):
        command.upgrade(config, "head")
        _seed_existing_support(source_engine)
        source_before = _snapshot(source_engine, source_schema)
        assert source_before[0] == ScriptDirectory.from_config(config).get_current_head()
        assert source_before[1:] == (
            "pg-user@booker.test", "Existing ticket", "Existing body"
        )

        dump = _pg_tool(
            container_id, "pg_dump", "--username", url.username,
            "--dbname", url.database, "--schema", source_schema,
            "--format=custom", "--no-owner", "--no-acl",
        )
        assert dump.startswith(b"PGDMP"), "pg_dump did not produce a custom archive"

        with psycopg.connect(
            host=url.host, port=url.port or 5432, dbname=url.database,
            user=url.username, password=url.password, autocommit=True,
        ) as admin:
            admin.execute(
                psycopg_sql.SQL("CREATE DATABASE {}").format(
                    psycopg_sql.Identifier(target_database)
                )
            )

        # The target is test-only and remains inside the service container until job teardown.
        _pg_tool(
            container_id, "pg_restore", "--exit-on-error", "--no-owner", "--no-acl",
            "--username", url.username, "--dbname", target_database, archive=dump,
        )

        restored_engine = create_engine(target_url, future=True)
        try:
            assert _snapshot(restored_engine, source_schema) == source_before
        finally:
            restored_engine.dispose()
        assert _snapshot(source_engine, source_schema) == source_before
