-- Collection lifecycle and stable audit pagination.
-- Additive: archived collections keep their rows, items and grants; only the active
-- collection list/selection changes. Permanent deletion is handled in a transaction by the
-- server after re-checking both emptiness and grant references.
alter table collections add column if not exists archived_at timestamptz;

create index if not exists collections_tenant_active
  on collections (tenant_id, archived_at, title);

-- Stable keyset pagination for the tenant activity feed.
create index if not exists audit_events_tenant_time_id
  on audit_events (tenant_id, created_at desc, id desc);

create index if not exists audit_events_tenant_actor_time_id
  on audit_events (tenant_id, actor_id, created_at desc, id desc);

grant select, insert, update, delete on collections to akademik_app;
