-- The experimental agent registry. Kept apart from the switch's own tables so that it can be removed.
create table registry_agents (
    id            text primary key,
    agent_id      text not null references agents (id),
    app_id        text not null references payment_apps (id),
    registered_at timestamptz not null,
    withdrawn_at  timestamptz
);
create unique index registry_agents_one_active on registry_agents (agent_id) where withdrawn_at is null;

create table registry_bindings (
    id                text primary key,
    user_id           text not null references users (id),
    agent_id          text not null references agents (id),
    per_payment_limit bigint not null check (per_payment_limit > 0),
    monthly_limit     bigint not null check (monthly_limit >= per_payment_limit),
    created_at        timestamptz not null,
    revoked_at        timestamptz
);
create unique index registry_bindings_one_active on registry_bindings (user_id, agent_id) where revoked_at is null;

-- One row for each payment an agent tried. Never changed.
create table registry_audit (
    id              bigint generated always as identity primary key,
    at              timestamptz not null,
    txn_id          text not null references transactions (id),
    agent_id        text not null references agents (id),
    user_id         text not null references users (id),
    registration_id text references registry_agents (id),
    binding_id      text references registry_bindings (id),
    allowed         boolean not null,
    rule            text,
    reason          text
);
create index registry_audit_by_agent on registry_audit (agent_id, id);
