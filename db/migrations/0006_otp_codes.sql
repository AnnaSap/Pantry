-- 0006 · one-time codes: a chain whose sign-in is a code sent by SMS (Rami
-- Levy) gets the code from the household's phone, which forwards every such
-- message to POST /api/otp. The runner waits for the row that arrives after
-- it asked the site to send a code, and marks it used. Idempotent.

create table if not exists schema_migrations (
  name        text primary key,
  applied_at  timestamptz not null default now()
);

create table if not exists otp_codes (
  id           bigserial primary key,
  provider     text,                              -- null when the phone doesn't know which chain sent it
  code         text not null,
  sender       text not null default '',          -- the SMS sender, as the phone saw it
  received_at  timestamptz not null default now(),
  used_at      timestamptz
);

create index if not exists otp_codes_received_idx on otp_codes (received_at desc);

insert into schema_migrations (name) values ('0006_otp_codes.sql') on conflict do nothing;
