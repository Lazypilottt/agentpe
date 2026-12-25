import type { Rule } from '@agentpe/client';
import { useEffect, useState } from 'react';
import { formatRule } from '../format.ts';
import { useLive } from '../live.tsx';

const BLOCKS: Record<string, string> = {
  'upi-core': 'Ordinary payments',
  'upi-circle': 'UPI Circle',
  'reserve-pay': 'Reserve Pay',
  autopay: 'AutoPay',
  'agent-registry': 'Agent registry (experimental)',
};

export function Rules() {
  const { data: rules, error } = useLive<Rule[]>('/rules');
  const [search, setSearch] = useState('');
  const loaded = rules !== undefined;
  useEffect(() => {
    if (loaded) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, [loaded]);

  const wanted = search.trim().toLowerCase();
  const shown = rules?.filter((rule) =>
    `${rule.id} ${rule.description} ${rule.quote}`.toLowerCase().includes(wanted),
  );
  return (
    <section>
      <h1>Rulebook</h1>
      <p>
        The switch reads every limit from here. “Verified” means it was checked against the NPCI or
        RBI document. “Secondary” means it comes from notes or press reports about one.
      </p>
      {error && <p role="alert">{error}</p>}
      <input
        type="search"
        placeholder="Search rules"
        aria-label="Search rules"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      {shown?.length === 0 && <p className="empty">No rule matches “{search}”.</p>}
      {Object.entries(BLOCKS).map(([block, name]) => {
        const rules = shown?.filter((rule) => rule.block === block) ?? [];
        if (rules.length === 0) return null;
        return (
          <section key={block}>
            <h2>{name}</h2>
            {rules.map((rule) => (
              <Entry key={rule.id} rule={rule} />
            ))}
          </section>
        );
      })}
    </section>
  );
}

function Entry({ rule }: { rule: Rule }) {
  return (
    <article id={rule.id} className="rule-entry">
      <header>
        <code>{rule.id}</code>
        <span className="figure">{formatRule(rule)}</span>
      </header>
      <p>{rule.description}</p>
      <blockquote>{rule.quote}</blockquote>
      <p className="muted">
        {rule.confidence === 'verified' ? '✓ Verified' : 'Secondary'} ·{' '}
        <a href={rule.source_url} rel="noreferrer">
          {rule.source_title}
        </a>
        , read {rule.retrieved}
        {rule.primary_ref && (
          <>
            {' '}
            · Original:{' '}
            {rule.primary_ref.url ? (
              <a href={rule.primary_ref.url} rel="noreferrer">
                {rule.primary_ref.document}
              </a>
            ) : (
              rule.primary_ref.document
            )}
            , {rule.primary_ref.clause}
          </>
        )}
        {rule.open_question && <> · Open question {rule.open_question}</>}
      </p>
    </article>
  );
}
