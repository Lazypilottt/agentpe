create table delegations (
  id              text primary key,
  status          text not null,
  primary_id      text not null references users,
  secondary_type  text not null check (secondary_type in ('person', 'device', 'software', 'ai')),
  -- A user for a person, otherwise one of the primary user's agents.
  secondary_id    text not null,
  secondary_name  text not null,
  mode            text not null check (mode in ('full', 'partial')),
  -- Limits the primary user set below the rulebook's.
  per_txn_limit   bigint check (per_txn_limit > 0),
  monthly_limit   bigint check (monthly_limit > 0),
  linked_at       timestamptz not null,
  ended_at        timestamptz
);
create index on delegations (primary_id, status);
create unique index one_primary_per_secondary on delegations (secondary_type, secondary_id) where status = 'active';

-- Something the primary user has to act on: a PIN for partial delegation, or a signed action for software.
create table approvals (
  id            text primary key,
  kind          text not null check (kind in ('pin', 'user_action')),
  status        text not null,
  delegation_id text not null references delegations,
  payee_vpa     text not null references vpas,
  amount        bigint not null check (amount > 0),
  client_ref    text,
  note          text,
  txn_id        text references transactions,
  created_at    timestamptz not null,
  expires_at    timestamptz not null
);
create index on approvals (delegation_id, status);
create index on approvals (status, expires_at);

-- Public keys of bank apps that may sign user actions.
create table device_keys (
  id         text primary key,
  user_id    text not null references users,
  jwk        text not null,
  created_at timestamptz not null
);

create table used_action_tokens (
  id         text primary key,
  expires_at timestamptz not null
);
