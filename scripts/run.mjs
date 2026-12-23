import readline from 'node:readline/promises';
import { spawn } from 'node:child_process';

const categories = ['Two Wheeler', 'Private Car', 'GCV', 'PCV', 'Breakin', 'ALL'];

const argv = process.argv.slice(2);
const flags = argv.filter((a) => a.startsWith('--'));
let category = argv.find((a) => !a.startsWith('--'));
const specFlag = flags.find((f) => f.startsWith('--spec='));
const spec = specFlag ? specFlag.slice('--spec='.length) : 'tests/motor-quote.spec.js';
let headed = flags.includes('--headed');

if (!category) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log('\nVehicle category select pannunga:');
  categories.forEach((c, i) =>
    console.log(`  ${i + 1}. ${c === 'ALL' ? 'ALL (use Product column from Excel for every row)' : c}`)
  );
  const pick = Number(await rl.question('\nNumber: '));
  category = categories[pick - 1];
  if (!category) {
    console.log('Invalid choice');
    process.exit(1);
  }
  headed = (await rl.question('Do you want to see the browser? (y/N): ')).trim().toLowerCase() === 'y';
  rl.close();
}

const args = ['playwright', 'test', spec, '--project=chromium'];
if (headed) args.push('--headed');

console.log(`\nRunning ${spec} for category: ${category}\n`);
const child = spawn('npx', args, {
  stdio: 'inherit',
  env: { ...process.env, CATEGORY: category },
});

child.on('exit', (code) => {
  if (code !== 0 && process.env.AI_DIAGNOSE !== 'off') {
    console.log('\n--- AI diagnosis ---');
    spawn('node', ['scripts/diagnose.mjs'], { stdio: 'inherit' }).on('exit', () =>
      process.exit(code ?? 1)
    );
  } else {
    process.exit(code ?? 1);
  }
});