#!/usr/bin/env node
// Pushes one run event to Grafana Loki for the cron scripts.
// Usage: node scripts/loki-event.js <job> <labels-json> <fields-json>

const [job, labels, fields] = process.argv.slice(2);

async function main() {
  const { grafana } = require('../keys.js');
  if (!grafana) return;
  const ts = Date.now();
  const res = await fetch(`${grafana.lokiUrl}/loki/api/v1/push`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Basic ${Buffer.from(`${grafana.user}:${grafana.apiKey}`).toString('base64')}`,
    },
    body: JSON.stringify({
      streams: [{
        stream: { job, ...JSON.parse(labels) },
        values: [[`${ts}000000`, JSON.stringify({ ...JSON.parse(fields), ts })]],
      }],
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Loki push returned ${res.status}`);
}

main().catch(err => console.error(`Loki event not sent: ${err.message}`));
