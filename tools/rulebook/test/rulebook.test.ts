import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { rulesPage } from '../src/docs.ts';
import { checkFile, loadRulebook, REPO_ROOT, type RuleFile } from '../src/index.ts';

const schema = JSON.parse(
  readFileSync(join(REPO_ROOT, 'rules/schema/rulebook.schema.json'), 'utf8'),
) as object;

const valid = (): RuleFile => ({
  block: 'demo',
  title: 'Demo',
  experimental: false,
  rules: [
    {
      id: 'demo.cap',
      description: 'A cap used in tests.',
      value: { amount: 100, unit: 'paise' },
      scope: ['pay'],
      source_url: 'https://example.com/source',
      source_title: 'Example',
      quote: 'A quote that is long enough.',
      retrieved: '2026-12-22',
      confidence: 'secondary',
      primary_ref: { document: 'Circular', clause: '1' },
    },
  ],
});

const check = (file: unknown, path = 'rules/demo.yaml') =>
  checkFile(path, file, schema, new Set(['OQ-1']));

describe('rulebook', () => {
  it('accepts the rulebook in this repository', () => {
    const { files, errors } = loadRulebook();
    expect(errors).toEqual([]);
    expect(files.length).toBeGreaterThanOrEqual(5);
  });

  it('is what docs/rules.md shows (run `pnpm rules:docs` after a change)', () => {
    const page = rulesPage(loadRulebook().files.map((file) => file.data));
    expect(readFileSync(join(REPO_ROOT, 'docs/rules.md'), 'utf8')).toBe(page);
  });

  it('accepts a well-formed file', () => {
    expect(check(valid())).toEqual([]);
  });

  it.each(['source_url', 'quote', 'confidence', 'value', 'retrieved'] as const)(
    'rejects a rule without %s',
    (field) => {
      const file = valid();
      delete (file.rules[0] as Partial<RuleFile['rules'][number]>)[field];
      expect(check(file).join()).toContain(field);
    },
  );

  it('rejects amounts that are not whole paise', () => {
    const file = valid();
    file.rules[0]!.value = { amount: 1.5, unit: 'paise' };
    expect(check(file)).not.toEqual([]);
  });

  it('rejects "verified" without an NPCI or RBI source', () => {
    const file = valid();
    file.rules[0]!.confidence = 'verified';
    expect(check(file).join()).toContain('not an NPCI or RBI page');
  });

  it('rejects an open question that is not listed', () => {
    const file = valid();
    file.rules[0]!.open_question = 'OQ-99';
    expect(check(file).join()).toContain('OQ-99');
  });

  it('requires experimental files to live in rules/experimental with a notice', () => {
    const file = { ...valid(), experimental: true };
    expect(check(file).join()).toContain('notice');
    expect(check({ ...file, notice: 'Experimental.' }).join()).toContain('folder');
  });
});
