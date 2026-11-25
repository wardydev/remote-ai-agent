<?php
// Dummy worker only; no application includes or external requests.
$rawTicks = getenv('DUMMY_MAX_TICKS') ?: '0';
if (!ctype_digit($rawTicks)) {
    fwrite(STDERR, "DUMMY_MAX_TICKS must be a nonnegative integer\n");
    exit(1);
}
$maxTicks = (int) $rawTicks;
$tick = 0;
function logEvent(string $event, int $tick): void {
    echo json_encode(['event' => $event, 'tick' => $tick, 'pid' => getmypid(), 'timestamp' => gmdate('c')]) . PHP_EOL;
    flush();
}
logEvent('started', $tick);
while ($maxTicks === 0 || $tick < $maxTicks) {
    sleep(1);
    logEvent('tick', ++$tick);
}
logEvent('stopped', $tick);
