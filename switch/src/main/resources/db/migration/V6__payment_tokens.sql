-- One payment an agent allows a shop to take, for carrying through a checkout protocol.
create table payment_tokens (
  token_hash  text primary key,
  agent_id    text not null references agents,
  user_id     text not null references users,
  source_type text not null check (source_type in ('block', 'delegation')),
  source_id   text not null,
  merchant_id text not null references merchants,
  amount      bigint not null check (amount > 0),
  used        boolean not null default false,
  expires_at  timestamptz not null
);
