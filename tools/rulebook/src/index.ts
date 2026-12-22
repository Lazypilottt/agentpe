import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { parse } from 'yaml';

export type RuleValue =
  | { amount: number; unit: 'paise' | 'count' | 'hours' | 'days' | 'months' }
  | { flag: boolean; unit: 'boolean' };

export interface Rule {
  id: string;
  description: string;
  value: RuleValue;
  scope: string[];
  source_url: string;
  source_title: string;
  quote: string;
  retrieved: string;
  confidence: 'verified' | 'secondary';
  primary_ref?: { document: string; clause: string; url?: string };
  open_question?: string;
}

export interface RuleFile {
  block: string;
  title: string;
  experimental: boolean;
  notice?: string;
  rules: Rule[];
}

export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

export interface LoadResult {
  files: { path: string; data: RuleFile }[];
  errors: string[];
}

const yamlFiles = (dir: string): string[] =>
  readdirSync(dir)
    .filter((name) => name.endsWith('.yaml'))
    .sort()
    .map((name) => join(dir, name));

/** Checks one parsed file against the schema and the rules a schema cannot express. */
export function checkFile(
  path: string,
  data: unknown,
  schema: object,
  openQuestions: Set<string>,
): string[] {
  const ajv = new Ajv2020({ allErrors: true });
  if (!ajv.validate(schema, data)) {
    return (ajv.errors ?? []).map((e) => `${path}: ${e.instancePath || '/'} ${e.message}`);
  }
  const file = data as RuleFile;
  const errors: string[] = [];
  if (basename(path) !== `${file.block}.yaml`) errors.push(`${path}: block is "${file.block}"`);
  if (path.includes('experimental') !== file.experimental) {
    errors.push(`${path}: "experimental" must match the folder the file is in`);
  }
  for (const rule of file.rules) {
    if (rule.open_question && !openQuestions.has(rule.open_question)) {
      errors.push(`${path}: ${rule.id} names ${rule.open_question}, not in docs/open-questions.md`);
    }
    if (rule.confidence === 'verified' && !/(npci|rbi)\.org\.in/.test(rule.source_url)) {
      errors.push(`${path}: ${rule.id} is "verified" but its source is not an NPCI or RBI page`);
    }
    if (rule.confidence === 'secondary' && !rule.primary_ref) {
      errors.push(`${path}: ${rule.id} is "secondary" and must name the primary_ref to check`);
    }
  }
  return errors;
}

export function loadRulebook(root: string = REPO_ROOT): LoadResult {
  const rulesDir = join(root, 'rules');
  const schema = JSON.parse(readFileSync(join(rulesDir, 'schema/rulebook.schema.json'), 'utf8'));
  const questions = new Set(
    readFileSync(join(root, 'docs/open-questions.md'), 'utf8').match(/OQ-\d+/g) ?? [],
  );
  const result: LoadResult = { files: [], errors: [] };
  const seen = new Map<string, string>();
  for (const path of [...yamlFiles(rulesDir), ...yamlFiles(join(rulesDir, 'experimental'))]) {
    const data: unknown = parse(readFileSync(path, 'utf8'));
    const errors = checkFile(path, data, schema, questions);
    result.errors.push(...errors);
    if (errors.length > 0) continue;
    const file = data as RuleFile;
    for (const rule of file.rules) {
      const first = seen.get(rule.id);
      if (first) result.errors.push(`${path}: ${rule.id} is already defined in ${first}`);
      seen.set(rule.id, path);
    }
    result.files.push({ path, data: file });
  }
  return result;
}
