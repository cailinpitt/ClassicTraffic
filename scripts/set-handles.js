// Moves every bot to a handle on classictraffic.fyi. Safe to re-run.
//
//   node scripts/set-handles.js plan                 show old and new handles
//   node scripts/set-handles.js dns                  create the DNS records (needs the cf CLI)
//   node scripts/set-handles.js use-ids              make keys.js log in by DID, not handle
//   node scripts/set-handles.js rename [--only a,b]  change the handles
//
// Run use-ids on every machine with a keys.js before renaming: a login by the
// old handle stops working.
const Fs = require('fs');
const Path = require('path');
const { execFileSync } = require('child_process');
const { AtpAgent } = require('@atproto/api');
const argv = require('minimist')(process.argv.slice(2));
const keys = require('../keys.js');

const DOMAIN = 'classictraffic.fyi';
const KEYS_FILE = Path.join(__dirname, '..', 'keys.js');
const PUBLIC_API = 'https://public.api.bsky.app';

const handleFor = key => key === 'meta' ? DOMAIN
  : `${key === 'roadtrip' ? 'roadtrips' : key}.${DOMAIN}`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const api = new AtpAgent({ service: PUBLIC_API });

async function didFor(account) {
  if (account.identifier.startsWith('did:')) return account.identifier;
  const { data } = await api.com.atproto.identity.resolveHandle({ handle: account.identifier });
  return data.did;
}

async function accounts() {
  const only = argv.only ? String(argv.only).split(',') : null;
  const list = [];
  for (const [key, account] of Object.entries(keys.accounts)) {
    if (only && !only.includes(key)) continue;
    list.push({ key, account, did: await didFor(account), handle: handleFor(key) });
  }
  return list;
}

async function plan() {
  for (const { key, account, did, handle } of await accounts()) {
    console.log(`${key.padEnd(15)} ${account.identifier.padEnd(42)} ${did}  ->  @${handle}`);
  }
}

// A TXT record at _atproto.<handle> is how a domain proves it owns an account
async function dns() {
  const cf = args => JSON.parse(execFileSync('cf', args, { encoding: 'utf8' }));
  const listed = cf(['dns', 'records', 'list', '-z', DOMAIN, '--per-page', '500']);
  const existing = new Map((listed.result || listed).filter(r => r.type === 'TXT')
    .map(r => [r.name, r.content.replace(/"/g, '')]));
  let made = 0;
  for (const { did, handle } of await accounts()) {
    const name = `_atproto.${handle}`;
    const content = `did=${did}`;
    if (existing.get(name) === content) continue;
    if (existing.has(name)) throw new Error(`${name} already points somewhere else: ${existing.get(name)}`);
    cf(['dns', 'records', 'create', '-z', DOMAIN, '--body', JSON.stringify({ type: 'TXT', name, content: `"${content}"` })]);
    made++;
  }
  console.log(`${made} record(s) created, ${(await accounts()).length - made} already there`);
}

async function useIds() {
  let source = Fs.readFileSync(KEYS_FILE, 'utf8');
  const changes = (await accounts()).filter(a => !a.account.identifier.startsWith('did:'));
  if (changes.length === 0) return console.log('keys.js already logs in by DID');
  for (const { key, account, did } of changes) {
    const quoted = new RegExp(`(['"\`])@?${account.identifier.replace(/\./g, '\\.')}\\1`, 'g');
    if (!quoted.test(source)) throw new Error(`Couldn't find the identifier for ${key} in keys.js`);
    source = source.replace(quoted, `'${did}'`);
  }
  const backup = `${KEYS_FILE}.before-dids`;
  if (!Fs.existsSync(backup)) Fs.copyFileSync(KEYS_FILE, backup);
  Fs.chmodSync(backup, 0o600);
  // Swapped in whole, so a bot starting now never reads half a file
  const next = `${KEYS_FILE}.next.js`;
  Fs.writeFileSync(next, source, { mode: 0o600 });
  const written = require(next);
  for (const [key, account] of Object.entries(keys.accounts)) {
    if (written.accounts[key]?.password !== account.password) throw new Error(`Rewrite would change ${key}; keys.js left alone`);
  }
  Fs.renameSync(next, KEYS_FILE);
  console.log(`${changes.length} account(s) now log in by DID (old file: ${Path.basename(backup)})`);
}

async function rename() {
  for (const { key, account, did, handle } of await accounts()) {
    if (!account.identifier.startsWith('did:')) throw new Error('Run use-ids first');
    try {
      const { data: found } = await api.com.atproto.identity.resolveHandle({ handle });
      if (found.did !== did) throw new Error(`@${handle} resolves to ${found.did}`);
      const agent = new AtpAgent({ service: keys.service });
      await agent.login({ identifier: did, password: account.password });
      if (agent.session.handle === handle) {
        console.log(`[${key}] already @${handle}`);
        continue;
      }
      const old = agent.session.handle;
      await agent.com.atproto.identity.updateHandle({ handle });
      console.log(`[${key}] @${old} -> @${handle}`);
      await sleep(1500);
    } catch (error) {
      console.error(`[${key}] ${error.message}`);
      process.exitCode = 1;
    }
  }
}

const commands = { plan, dns, 'use-ids': useIds, rename };
const command = commands[argv._[0]];
if (!command) {
  console.error(`Usage: node scripts/set-handles.js ${Object.keys(commands).join('|')}`);
  process.exit(1);
}
command().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
