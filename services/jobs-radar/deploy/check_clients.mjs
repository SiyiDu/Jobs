// Run without npm dependencies in both public and private checkouts.
import { readFileSync, lstatSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CLIENT_PROTOCOL_HEADERS } from '../contracts/client-headers.js';

const repo = new URL('../../../', import.meta.url);
const json = name => JSON.parse(readFileSync(new URL(name, repo), 'utf8'));
const tracked = execFileSync('git', ['ls-files', '-z'], {cwd: fileURLToPath(repo), encoding: 'utf8'});
if (tracked.split('\0').some(name => /(^|\/)(?:\.qa|\.private|vendor|notes|resumes|node_modules)\/|\.(?:sqlite3?|tgz|pem|key|db|map)$|(^|\/)\.env$/.test(name))) {
  throw Error('Private or generated material found in Git');
}
const name = '@agile-avocation/ui-pro';
const tag = 'ui-pro-1.1.0';
const asset = 'agile-avocation-' + tag + '.tgz';
const web = 'services/jobs-radar/web/';
let integrity;
for (const dir of [web, 'extensions/speedyapply-local/']) {
  const path = 'file:' + (dir === web ? '' : '../../' + web) + 'vendor/' + asset;
  const lock = json(dir + 'package-lock.json').packages;
  const dep = lock['node_modules/' + name];
  const group = dir === web ? 'dependencies' : 'devDependencies';
  if (json(dir + 'package.json')[group][name] !== path || lock[''][group][name] !== path ||
      dep.resolved !== path || !/^sha512-[a-zA-Z0-9+/]{86}==$/.test(dep.integrity) ||
      (integrity && dep.integrity !== integrity)) throw Error('UI Pro lockfiles disagree');
  integrity = dep.integrity;
}
function verify(data) {
  if ('sha512-' + createHash('sha512').update(data).digest('base64') !== integrity) {
    throw Error('Licensed input integrity mismatch');
  }
  return data;
}
function readVerified(path) {
  if (!lstatSync(path).isFile() || lstatSync(new URL('.', path)).isSymbolicLink()) {
    throw Error('Expected a regular licensed archive');
  }
  return verify(readFileSync(path));
}
const protocol = readFileSync(new URL('../jobs_radar/client_protocol.py', import.meta.url), 'utf8');
const version = protocol.match(/^VERSION = '(\d+)'$/m)?.[1];
if (!version || CLIENT_PROTOCOL_HEADERS['X-Jobs-Protocol'] !== version) throw Error('Client protocol mismatch');

if (process.argv.includes('--licensed') || process.argv.includes('--restore')) {
  const vendor = new URL(web + 'vendor/', repo);
  const archive = new URL(asset, vendor);
  if (!existsSync(archive) && process.argv.includes('--restore')) {
    mkdirSync(vendor, {recursive: true});
    if (lstatSync(vendor).isSymbolicLink()) throw Error('Expected a real vendor directory');
    // Share the verified download with Cue. CI stages its own archive in vendor.
    const cache = new URL('../_private/vendor/', repo);
    const shared = new URL(asset, cache);
    if (!existsSync(shared)) {
      console.log('Downloading ' + tag + ' from the private Jobs release…');
      const bytes = execFileSync('gh', ['release', 'download', tag, '--repo', 'SiyiDu/Jobs-build-inputs',
        '--pattern', asset, '--output', '-'], {maxBuffer: 8 * 1024 * 1024});
      verify(bytes);
      mkdirSync(cache, {recursive: true, mode: 0o700});
      if (lstatSync(cache).isSymbolicLink()) throw Error('Expected a real cache directory');
      writeFileSync(shared, bytes, {flag: 'wx', mode: 0o600});
    }
    writeFileSync(archive, readVerified(shared), {flag: 'wx', mode: 0o600});
  }
  readVerified(archive);
}
