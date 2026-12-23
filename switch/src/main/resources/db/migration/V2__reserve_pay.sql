-- Software acting for one user. Its token can ask and spend within limits, never approve.
create table agents (
  id         text primary key,
  user_id    text not null references users,
  name       text not null,
  token_hash text not null unique,
  created_at timestamptz not null,
  revoked_at timestamptz
);

create table blocks (
  id           text primary key,
  status       text not null,
  user_id      text not null references users,
  mobile       text not null,
  payer_vpa    text not null references vpas,
  merchant_id  text not null references merchants,
  merchant_vpa text not null references vpas,
  amount       bigint not null check (amount > 0),
  valid_days   int not null check (valid_days > 0),
  requested_by text not null,
  actor_id     text not null,
  note         text,
  created_at   timestamptz not null,
  approved_at  timestamptz,
  -- When the request lapses, then when the block does.
  expires_at   timestamptz not null,
  ended_at     timestamptz
);
create index on blocks (user_id, created_at desc);
create index on blocks (status, expires_at);

-- The switch checks this and names the rule. The index makes sure two requests at once cannot slip past.
create unique index one_active_block_per_merchant on blocks (mobile, merchant_id) where status = 'active';
