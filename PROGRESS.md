# Progress

## Needs you

- [ ] **Check the rulebook against NPCI and RBI documents.** Their sites were not reachable from the build machine, so all rules are `secondary`. The list of documents, with links, is in `docs/sources/manifest.json`; each rule's `primary_ref` names the clause.
- [ ] **Push the repository to GitHub** so CI can run for the first time.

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

### Task 2. Scaffold and CI

- **Built:** the switch project (Kotlin 2.5, JDK 25, Ktor 3.6, Gradle 9.9), a pnpm workspace, a dashboard shell, Docker Compose, GitHub Actions, the licence and a README skeleton.
- **Files:** `switch/`, `dashboard/`, `compose.yaml`, `.github/workflows/ci.yml`, `README.md`, `LICENSE`.
- **Try it:** `cd switch && ./gradlew check`, then `RULES_DIR=../rules ./gradlew run` and open `/healthz`.
- **Tests:** 5 passing in the switch. A rulebook with an invalid value stops start-up with the file and field named.
- **Choices:** Exposed instead of jOOQ, because it needs no code generation against a running database, so a fresh clone builds with one command.
- **Limitations:** GitHub Actions has not run yet; that needs the repository to be pushed.

## Ideas

- A second rulebook profile with the ₹2,000 first-day figure, to test agents against both readings.
