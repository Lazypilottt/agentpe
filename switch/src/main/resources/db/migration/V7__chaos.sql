-- Chaos mode. Runs outlive a sandbox reset, so that a run can be replayed on a fresh sandbox.
create table chaos_runs (
  id                text primary key,
  number            bigint generated always as identity,
  seed              bigint not null,
  response_delay_ms bigint not null,
  schedule          text not null,
  replay_of         text references chaos_runs,
  status            text not null check (status in ('running', 'stopped')),
  payments          int not null default 0,
  started_at        timestamptz not null,
  stopped_at        timestamptz
);
create unique index chaos_runs_one_running on chaos_runs (status) where status = 'running';

-- What a run did. until is when the switch finishes the payment or brings the bank back.
create table chaos_faults (
  id          bigint generated always as identity primary key,
  run_id      text not null references chaos_runs,
  payment     int not null,
  plan        text not null,
  fault       text not null,
  txn_id      text not null,
  target      text,
  at          timestamptz not null,
  until       timestamptz,
  done        boolean not null default false,
  checks_left int not null default 0
);
create index chaos_faults_txn on chaos_faults (txn_id);
create index chaos_faults_open on chaos_faults (until) where not done;
