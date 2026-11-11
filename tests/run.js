// Usage: node tests/run.js [perft|extra|equiv|bench|all]
//   default (no arg): perft + extra (fast). equiv (old engine at depth 4) and bench are slow.
const TestSuite = require('./suite.js');

(async () => {
  const which = process.argv[2] || 'test';
  const log = (line) => console.log(line);
  let ok = true;
  if (which === 'perft' || which === 'test' || which === 'all') ok = (await TestSuite.runPerft(log)) && ok;
  if (which === 'extra' || which === 'test' || which === 'all') ok = (await TestSuite.runExtra(log)) && ok;
  if (which === 'equiv' || which === 'all') ok = (await TestSuite.runEquivalence(log)) && ok;
  if (which === 'bench' || which === 'all') await TestSuite.runBench(log);
  console.log(ok ? '\nOK' : '\nFAILED');
  process.exit(ok ? 0 : 1);
})();
