"""LOCAL catalog bench harness for T09/P07 prep.

Ephemeral in-memory SQLite + TestClient (same pattern as API tests).
Does **not** claim staging p95. Prints JSON summary to stdout.

Usage:
  cd apps/api && .venv/bin/python ../../infra/catalog_bench_local.py --profiles 24
  # or from repo root:
  apps/api/.venv/bin/python infra/catalog_bench_local.py --profiles 24
  apps/api/.venv/bin/python infra/catalog_bench_local.py --profiles 24 --venues 76 --rounds 20
"""

from __future__ import annotations

import argparse
import json
import math
import os
import statistics
import sys
import time
from datetime import timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
API_ROOT = ROOT / "apps" / "api"
sys.path.insert(0, str(API_ROOT))
os.chdir(API_ROOT)
os.environ.setdefault("BOOKER_RUNTIME_ENV", "test")
os.environ.setdefault("BOOKER_PAYMENT_PROVIDER", "stub")


def seed_catalog(client, sessions, profiles, venues, city):
    from booker_api.models import Artist, AvailabilitySlot, Venue, VenueHall
    from booker_api.security import now
    from tests.test_catalog_search_pagination import _seed_artists, _seed_venues

    # In mixed mode artist 0 is unpublished. Venue 11 has only a busy
    # large hall and a free 100-seat hall, below the 150-guest threshold.
    published = range(1 if venues else 0, profiles)
    _seed_artists(client, sessions, profiles, published=set(published))
    if venues:
        _seed_venues(client, sessions, venues)
    with sessions() as db:
        if db.query(Artist).count() != profiles or db.query(Venue).count() != venues:
            raise RuntimeError("Unexpected synthetic supply count")
        if venues and db.get(Artist, "artist-000").publication_enabled:
            raise RuntimeError("Expected an unpublished artist")
        if city != "Москва":
            db.query(Artist).update({Artist.city: city})
            db.query(Venue).update({Venue.city: city})
        start = now() + timedelta(days=5)
        for i in range(venues):
            hall = f"big-hall-{i:03d}"
            db.add(
                VenueHall(
                    id=hall, venue_id=f"venue-{i:03d}", name="Large", capacity=200
                )
            )
            db.add(
                AvailabilitySlot(
                    resource_type="hall",
                    resource_id=hall,
                    starts_at=start,
                    ends_at=start + timedelta(hours=3),
                    status="open",
                )
            )
            if i == 11:
                db.add(
                    AvailabilitySlot(
                        resource_type="hall",
                        resource_id=hall,
                        starts_at=start + timedelta(hours=1),
                        ends_at=start + timedelta(hours=2),
                        status="busy",
                    )
                )
        db.commit()
    return tuple(f"artist-{i:03d}" for i in published) + tuple(
        f"venue-{i:03d}" for i in range(venues) if i != 11
    )


def measure(samples):
    times, counts, sizes = zip(*samples)

    # Nearest rank, including the first observation.
    def percentile(p):
        return round(sorted(times)[math.ceil(len(times) * p / 100) - 1], 3)

    return {
        "latency_ms": {
            "samples": [round(x, 3) for x in times],
            "median": round(statistics.median(times), 3),
            "mean": round(statistics.mean(times), 3),
            "p50": percentile(50),
            "p95": percentile(95),
        },
        "sql_statements": {
            "samples": counts,
            "median": statistics.median(counts),
            "min": min(counts),
            "max": max(counts),
        },
        "response_bytes": {"min": min(sizes), "max": max(sizes)},
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Booker LOCAL catalog bench")
    parser.add_argument(
        "--profiles",
        type=int,
        default=24,
        help="Artists to seed (one unpublished in mixed mode)",
    )
    parser.add_argument(
        "--venues", type=int, default=0, help="Enable mixed supply with N venues"
    )
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--city", default="Москва")
    args = parser.parse_args()

    if args.rounds < 1 or args.profiles < 1 or args.venues < 0:
        parser.error("rounds and profiles must be positive, venues nonnegative")
    if args.venues and (
        args.profiles < 2
        or args.venues < 12
        or not 80 <= args.profiles + args.venues <= 150
    ):
        parser.error(
            "mixed mode requires 80–150 total, at least 2 artists and 12 venues"
        )

    from booker_api.db import (
        Base,
        enable_sqlite_foreign_keys,
        ensure_sqlite_columns,
        get_db,
    )
    from booker_api.legal_registry import seed_draft_versions
    from booker_api.main import app
    from booker_api.rate_limit import auth_limiter, webhook_limiter
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine, event
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool

    eng = enable_sqlite_foreign_keys(
        create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
            future=True,
        )
    )
    Base.metadata.create_all(bind=eng)
    ensure_sqlite_columns(eng)
    SessionLocal = sessionmaker(
        bind=eng, autoflush=False, autocommit=False, future=True
    )
    with SessionLocal() as db:
        seed_draft_versions(db)
        db.commit()

    def override():
        db = SessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override
    auth_limiter.reset()
    webhook_limiter.reset()

    sql_count = {"n": 0}

    def _count(conn, cursor, statement, parameters, context, executemany):
        sql_count["n"] += 1

    event.listen(eng, "before_cursor_execute", _count)

    client = TestClient(app, follow_redirects=False)
    client.event_hooks["response"].append(lambda response: response.raise_for_status())
    client.get("/health")
    expected = seed_catalog(client, SessionLocal, args.profiles, args.venues, args.city)
    params = {
        "city": args.city,
        "limit": min(24, args.profiles) if not args.venues else 24,
    }
    if args.venues:
        params["guests"] = 150

    def request_page(offset, cursor):
        sql_count["n"] = 0
        started = time.perf_counter()
        response = client.get(
            "/catalog/search-page",
            params={**params, **({"cursor": cursor} if cursor else {})},
        )
        elapsed = (time.perf_counter() - started) * 1000
        count = sql_count["n"]
        if response.status_code != 200 or not 1 <= count <= 25:
            raise RuntimeError(
                f"offset {offset}: HTTP {response.status_code}, SQL {count}"
            )
        body = response.json()
        page_ids = expected[offset : offset + params["limit"]]
        for key, prefix in (("items", "artist-"), ("venues", "venue-")):
            ids = tuple(row["id"] for row in body[key])
            if not page_ids or ids != tuple(
                item for item in page_ids if item.startswith(prefix)
            ):
                raise RuntimeError(f"offset {offset}: unexpected {key} IDs {ids}")
        for venue in body["venues"]:
            if [hall["capacity"] for hall in venue["matching_halls"]] != [200]:
                raise RuntimeError(f"unexpected matching halls for {venue['id']}")
        more = offset + len(page_ids) < len(expected)
        token = body["next_cursor"]
        valid_token = isinstance(token, str) and bool(token) and token != cursor
        cursor_ok = valid_token if more else token is None
        if body["has_more"] is not more or not cursor_ok:
            raise RuntimeError(f"offset {offset}: invalid continuation")
        return token, (elapsed, count, len(response.content)), sorted(body)

    first, second = [], []
    offsets = (0, 24) if args.venues else (0,)
    page_sizes = [len(expected[offset : offset + 24]) for offset in offsets]
    cursors = {}
    for _ in range(args.rounds):
        cursor = None
        for offset in offsets:
            cursor, sample, keys = request_page(offset, cursor)
            if cursor != cursors.setdefault(offset, cursor):
                raise RuntimeError(f"offset {offset}: unstable cursor")
            (first if offset == 0 else second).append(sample)
    if args.venues:
        # Validate the remaining IDs and terminal cursor outside timing samples.
        for offset in range(48, len(expected), 24):
            cursor, _, _ = request_page(offset, cursor)

    app.dependency_overrides.clear()
    summary = {
        "level": "LOCAL",
        "supply": "synthetic SQLite",
        "claim_staging_p95": False,
        "seed_mode": "test_catalog_search_pagination._seed_artists"
        + (" + _seed_venues" if args.venues else ""),
        "profiles_requested": args.profiles,
        "venues_requested": args.venues,
        "items_last_page": page_sizes[-1],
        "measured_page_sizes": page_sizes,
        "rounds": args.rounds,
        "http_status_last": 200,
        "response_keys": keys,
        **measure(first),
        **(
            {"next_page": measure(second), "validated_ids": len(expected)}
            if second
            else {}
        ),
        "index_proposals": [
            "artists(city, category, id) — verify EXPLAIN on PG before migration",
            "venues(city, id)",
            "availability_slots(resource_type, resource_id, starts_at) — only if ANALYZE wins",
        ],
        "still_required_for_T09": [
            "staging supply p50/p95",
            "EXPLAIN on factual engine",
            "mobile image HAR",
        ],
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
