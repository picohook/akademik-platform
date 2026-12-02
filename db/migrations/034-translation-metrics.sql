-- Content-free translation performance aggregates.
-- No selected text, translation, token, filename or path is stored here. The existing
-- translation_usage_daily remains the quota source; these columns add failure/timeout counts
-- and cumulative latency only. Historical rows start at zero, never backfilled.
alter table translation_usage_daily
  add column if not exists failures integer not null default 0;

alter table translation_usage_daily
  add column if not exists timeouts integer not null default 0;

alter table translation_usage_daily
  add column if not exists latency_ms bigint not null default 0;

alter table translation_usage_daily
  add column if not exists samples integer not null default 0;

grant select, insert, update, delete on translation_usage_daily to akademik_app;
