-- Whether a shop refunds as soon as it is asked, or decides each time.
alter table merchants add column refund_policy text not null default 'manual' check (refund_policy in ('auto', 'manual'));

create table refund_requests (
  id              text primary key,
  status          text not null,
  original_txn_id text not null references transactions,
  user_id         text not null references users,
  merchant_id     text not null references merchants,
  requested_by    text not null,
  actor_id        text not null,
  amount          bigint not null check (amount > 0),
  reason          text,
  refund_txn_id   text references transactions,
  created_at      timestamptz not null
);
create index on refund_requests (merchant_id, created_at desc);
create index on refund_requests (user_id, created_at desc);
