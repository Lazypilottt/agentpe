import { loadRulebook } from './index.ts';

const { files, errors } = loadRulebook();
if (errors.length > 0) {
  console.error(errors.join('\n'));
  console.error(`\nRulebook is not valid: ${errors.length} problem(s).`);
  process.exit(1);
}
const rules = files.flatMap((f) => f.data.rules);
const verified = rules.filter((r) => r.confidence === 'verified').length;
console.log(
  `Rulebook is valid: ${rules.length} rules in ${files.length} files ` +
    `(${verified} verified, ${rules.length - verified} secondary).`,
);
