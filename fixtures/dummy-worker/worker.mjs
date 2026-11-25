// No external requests, file changes, or production credentials.
const rawTicks = process.env.DUMMY_MAX_TICKS ?? '0';
if (!/^\d+$/.test(rawTicks) || !Number.isSafeInteger(Number(rawTicks))) {
  console.error('DUMMY_MAX_TICKS must be a nonnegative safe integer');
  process.exit(1);
}
const maxTicks = Number(rawTicks);
let tick = 0;
function log(event) {
  console.log(JSON.stringify({ event, tick, pid: process.pid, timestamp: new Date().toISOString() }));
}
log('started');
const timer = setInterval(() => {
  tick++;
  log('tick');
  if (maxTicks > 0 && tick >= maxTicks) stop();
}, 1_000);
function stop() {
  clearInterval(timer);
  log('stopped');
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
