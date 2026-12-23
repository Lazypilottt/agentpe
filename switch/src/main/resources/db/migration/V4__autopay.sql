create table mandates (
  id           text primary key,
  status       text not null,
  user_id      text not null references users,
  payer_vpa    text not null references vpas,
  merchant_id  text not null references merchants,
  merchant_vpa text not null references vpas,
  max_amount   bigint not null check (max_amount > 0),
  -- What the next debit takes. The merchant can change it, up to max_amount.
  next_amount  bigint not null check (next_amount > 0 and next_amount <= max_amount),
  frequency    text not null check (frequency in ('daily', 'weekly', 'monthly', 'quarterly', 'yearly')),
  start_date   date not null,
  end_date     date not null check (end_date >= start_date),
  note         text,
  -- How many debit dates have passed, and the next one.
  position     int not null default 0,
  next_due     timestamptz,
  -- When there is next something to do: send a notice, or debit.
  step_at      timestamptz,
  created_at   timestamptz not null,
  ended_at     timestamptz
);
create index on mandates (user_id, created_at desc);
create index on mandates (step_at) where step_at is not null;

create table mandate_debits (
  id             text primary key,
  mandate_id     text not null references mandates,
  status         text not null,
  amount         bigint not null check (amount > 0),
  needs_approval boolean not null,
  due_at         timestamptz not null,
  notified_at    timestamptz,
  approve_by     timestamptz,
  txn_id         text references transactions,
  reason         text,
  unique (mandate_id, due_at)
);
create index on mandate_debits (status, approve_by);
