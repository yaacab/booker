# Event build preview: isolated review gate

The private POST /event-build/preview is a local/test-only review surface.
BOOKER_EVENT_BUILD_PREVIEW_ENABLED defaults to false. The feature fails closed
on staging and production, or when configured for database-backed limits.
No production or staging activation is implied or approved.

## Bounds

- One admitted preview request per process before body parsing, through response
  completion. The process-global memory rate limit is 20 requests/minute;
  authenticated actor limit is 5/minute. These are **not distributed limits**.
- 8 KiB request body, 2 s receive deadline, bounded strict JSON/schema, no query
  parameters. Explicit timezone-aware interval; max 24 h duration and end no
  later than 366 days after the server clock. These are preview work limits,
  not a new booking rule.
- At most 300 compiled SELECT statements. The 2 s execution budget starts
  **after SQLAlchemy Session connection checkout**; it is not an end-to-end
  response SLA. Existing pool checkout can wait independently. No global pool
  or other route configuration is changed.
- SQLite acquires a scoped query-only connection, clips each busy wait to the
  remaining execution budget, and installs a deadline progress handler. It
  restores the prior busy/query-only settings and clears the handler on exit;
  failed restoration invalidates the connection. Synthetic file-backed lock
  contention and partial setup failure are exercised.
- PostgreSQL uses transaction-local READ ONLY and statement_timeout clipped to
  the remaining budget before each statement. Actual PostgreSQL execution and
  READ COMMITTED race handling are **not** proven by SQLite tests. The timeout
  update itself and driver/checkout latency make the deadline soft.

## Data and scope

Preview uses normal token validation without heartbeat updates or expired-token
cleanup, exact persisted active customer organization, explicit matching
workspace header and actual owner/admin/manager membership. No administrator
bypass. Public compatibility and known tariff references are revalidated,
including a last check of selected public candidates before the last actor
scope check. Revoked or changed candidate evidence is omitted as incomplete.
These are point-in-time checks, not a reservation or atomic guarantee of future
availability. Unpinned bounded scans are always reported as incomplete; raw
candidate counts, private calendars and blocker reasons are never projected.
No request, booking, hold, offer, payment or notification is written.

Before any deployed activation: independently prove real PostgreSQL locking,
timeout and read-only semantics, establish a safe hard checkout/deadline policy
and cross-worker admission/rate limits, review the private endpoint/UI and
legally approved release gates. Do not remove the deployment prohibition or
substitute a weaker fallback without explicit owner approval.
