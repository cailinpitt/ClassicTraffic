// Appeals a moderation label on the meta account (the Appeal button in the app does the same):
// a report of type "appeal" on the account, sent to the labeler that applied the label.
//   node scripts/appeal-label.js --labeler did:plc:... --reason "text"
const { AtpAgent } = require('@atproto/api');
const keys = require('../keys.js');
const argv = require('minimist')(process.argv.slice(2));

(async () => {
  const meta = keys.accounts.meta;
  const agent = new AtpAgent({ service: keys.service });
  await agent.login({ identifier: meta.identifier, password: meta.password });
  const res = await agent.withProxy('atproto_labeler', argv.labeler).com.atproto.moderation.createReport({
    reasonType: 'com.atproto.moderation.defs#reasonAppeal',
    reason: argv.reason,
    subject: { $type: 'com.atproto.admin.defs#repoRef', did: agent.session.did },
  });
  console.log('Appeal filed, report id', res.data.id);
})().catch(err => { console.error('Appeal failed:', err.message); process.exit(1); });
