-- Translation has its own daily counters. It deliberately does not share
-- ai_usage_daily with the Explain/Summarise feature, so one feature's usage
-- cannot exhaust the other's quota.
create table if not exists translation_usage_daily (
  day date not null,
  scope text not null check (scope in ('global', 'user')),
  subject text not null,
  used integer not null default 0 check (used >= 0),
  primary key (day, scope, subject)
);

create index if not exists translation_usage_daily_day_idx
  on translation_usage_daily (day);

grant select, insert, update, delete on translation_usage_daily to akademik_app;

comment on table translation_usage_daily is
  'Per-UTC-day translation counters; separate from ai_usage_daily. No selected text is stored.';
