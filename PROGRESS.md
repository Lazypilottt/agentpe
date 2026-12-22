# Progress

## Needs you

- [ ] **Check the rulebook against NPCI and RBI documents.** Their sites were not reachable from the build machine, so all rules are `secondary`. The list of documents, with links, is in `docs/sources/manifest.json`; each rule's `primary_ref` names the clause.

## Task log

### Task 1. Source check and rulebook

- **Built:** 31 rules in 5 files with value, scope, source, quote and confidence; a JSON Schema; a validator; 16 open questions with chosen defaults; a source manifest.
- **Files:** `rules/`, `docs/open-questions.md`, `docs/sources/manifest.json`, `tools/rulebook/`.
- **Try it:** `pnpm install && pnpm rules:validate`.
- **Tests:** 11 passing.
- **Where the sources differ from the roadmap:**
  - Merchant-only payments and the 6-month auto-revoke come from OC-201B, which covers devices, software and AI profiles. They are not applied to people with full delegation (OQ-4).
  - The first-24-hours limit is ₹5,000 in the circulars, but NPCI's product page is reported to say ₹2,000 (OQ-2).
  - RBI replaced its e-mandate circulars with one framework on 21 April 2026. The ₹15,000 limit is unchanged; ₹1 lakh applies to insurance, mutual funds and credit card bills.
- **Limitations:** quotes come from third-party notes that reproduce the circulars, not from the circulars themselves.

## Ideas

- A second rulebook profile with the ₹2,000 first-day figure, to test agents against both readings.
