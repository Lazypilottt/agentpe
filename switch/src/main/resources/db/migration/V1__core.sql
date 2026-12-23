-- Amounts are whole paise. Times are simulated time unless a column says "wall".

create table sim_state (
  id        int primary key default 1 check (id = 1),
  offset_ms bigint not null default 0,
  frozen_at timestamptz,
  flags     text not null default '{}'
);
insert into sim_state default values;

create table banks (
  id   text primary key,
  name text not null,
  up   boolean not null default true
);

create table payment_apps (
  id   text primary key,
  name text not null
);

create table users (
  id                text primary key,
  name              text not null,
  mobile            text not null unique,
  app_id            text not null references payment_apps,
  closed_user_group boolean not null default false,
  pin_salt          text not null,
  pin_hash          text not null,
  pin_failures      int not null default 0,
  pin_locked_until  timestamptz,
  created_at        timestamptz not null
);

-- available and blocked are a cache of the ledger, checked by `ledger verify`.
create table accounts (
  id          text primary key,
  holder_type text not null check (holder_type in ('user', 'merchant', 'system')),
  holder_id   text not null,
  bank_id     text references banks,
  available   bigint not null default 0,
  blocked     bigint not null default 0,
  created_at  timestamptz not null,
  check (available >= 0 and blocked >= 0)
);

create table merchants (
  id             text primary key,
  name           text not null,
  category       text not null,
  api_key_hash   text not null unique,
  webhook_url    text,
  webhook_secret text not null,
  created_at     timestamptz not null
);

create table vpas (
  address     text primary key check (address ~ '^[a-z0-9.-]+@agentpe$'),
  holder_type text not null check (holder_type in ('user', 'merchant')),
  holder_id   text not null,
  account_id  text not null references accounts
);

create table sessions (
  token_hash   text primary key,
  user_id      text not null references users on delete cascade,
  wall_expires timestamptz not null
);

create table transactions (
  id              text primary key,
  kind            text not null,
  status          text not null,
  payer_vpa       text not null references vpas,
  payee_vpa       text not null references vpas,
  payer_account   text not null references accounts,
  payee_account   text not null references accounts,
  amount          bigint not null check (amount > 0),
  source_type     text not null,
  source_id       text not null,
  from_blocked    boolean not null default false,
  initiated_by    text not null,
  actor_id        text not null,
  client_ref      text,
  note            text,
  original_txn_id text references transactions,
  failure_code    text,
  failure_rule    text,
  failure_message text,
  created_at      timestamptz not null,
  updated_at      timestamptz not null
);
create index on transactions (source_type, source_id, created_at);
create index on transactions (original_txn_id);
create index on transactions (created_at desc);
create index on transactions (client_ref);

create table collects (
  id         text primary key,
  status     text not null,
  payer_vpa  text not null references vpas,
  payee_vpa  text not null references vpas,
  amount     bigint not null check (amount > 0),
  client_ref text,
  note       text,
  txn_id     text references transactions,
  created_at timestamptz not null,
  expires_at timestamptz not null
);
create index on collects (status, expires_at);

create table ledger_journals (
  id     bigserial primary key,
  kind   text not null,
  txn_id text references transactions,
  ref_id text,
  at     timestamptz not null
);
create index on ledger_journals (txn_id);

create table ledger_entries (
  id         bigserial primary key,
  journal_id bigint not null references ledger_journals,
  account_id text not null references accounts,
  bucket     text not null check (bucket in ('available', 'blocked')),
  amount     bigint not null check (amount <> 0)
);
create index on ledger_entries (journal_id);
create index on ledger_entries (account_id, bucket);

create function ledger_is_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'the ledger is append-only';
end $$;

create trigger journals_append_only before update or delete on ledger_journals
  for each row execute function ledger_is_append_only();
create trigger entries_append_only before update or delete on ledger_entries
  for each row execute function ledger_is_append_only();

create function journal_sums_to_zero() returns trigger language plpgsql as $$
begin
  if (select sum(amount) from ledger_entries where journal_id = new.journal_id) <> 0 then
    raise exception 'journal % does not sum to zero', new.journal_id;
  end if;
  return null;
end $$;

create constraint trigger entries_sum_to_zero after insert on ledger_entries
  deferrable initially deferred for each row execute function journal_sums_to_zero();

create table events (
  id          bigserial primary key,
  -- Lets readers wait for older open transactions, so no event is skipped.
  xid         xid8 not null default pg_current_xact_id(),
  at          timestamptz not null,
  type        text not null,
  entity_type text not null,
  entity_id   text not null,
  txn_id      text,
  user_id     text,
  merchant_id text,
  data        text not null
);
create index on events (txn_id);
create index on events (entity_id);

create table idempotency_keys (
  principal   text not null,
  key         text not null,
  fingerprint text not null,
  status      int,
  body        text,
  wall_at     timestamptz not null default now(),
  primary key (principal, key)
);

create table webhook_deliveries (
  id           bigserial primary key,
  event_id     text not null,
  merchant_id  text not null references merchants,
  type         text not null,
  body         text not null,
  status       text not null default 'pending',
  attempts     int not null default 0,
  last_error   text,
  wall_next_at timestamptz not null default now()
);
create index on webhook_deliveries (status, wall_next_at);
