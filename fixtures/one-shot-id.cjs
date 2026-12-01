// Harmless one-shot CLI for testing the Agent runner. No network or file writes.
// Usage: node one-shot-id.cjs <numeric-id>; ID 13 intentionally exits with code 1.
const id = process.argv[2];
if (!id || !/^\d{1,20}$/.test(id) || process.argv.length !== 3) {
  console.error('Usage: node one-shot-id.cjs <numeric-id>');
  process.exitCode = 2;
} else {
  const success = id !== '13';
  console.log(JSON.stringify({ id, success, fixture: true }));
  process.exitCode = success ? 0 : 1;
}
