// One command after clone or pull. Never change Git state, browser data or production.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, globSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ext = 'extensions/speedyapply-local';
const service = 'services/jobs-radar';
const web = service + '/web';
const extensionOnly = process.argv.includes('--extension-only');
const windows = process.platform === 'win32';
const read = file => existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
const run = (command, args, cwd = '.') => execFileSync(command, args, { cwd, stdio: 'inherit' });
// Use the same npm as the caller, including on Windows and paths with spaces.
const npm = (cwd, ...args) => run(process.execPath, [process.env.npm_execpath, ...args], cwd);

function fingerprint(dir, patterns) {
  const hash = createHash('sha256').update([process.platform, process.arch, process.versions.modules].join('/'));
  for (const file of globSync(patterns, {cwd: dir}).sort()) {
    const path = join(dir, file);
    if (statSync(path).isFile()) hash.update(file).update('\0').update(readFileSync(path)).update('\0');
  }
  return hash.digest('hex');
}

function pythonSetup() {
  const python = resolve(service, '.venv', windows ? 'Scripts/python.exe' : 'bin/python');
  const stamp = service + '/.venv/.jobs-inputs';
  const key = fingerprint(service, ['pyproject.toml', 'requirements-lock.txt']);
  const valid = ([cmd, ...args]) => spawnSync(cmd, [...args, '-c',
    'import sys; sys.exit(sys.version_info < (3,12))'], {stdio: 'ignore'}).status === 0;
  if (!existsSync(python)) {
    const options = windows ? [['py', '-3.12'], ['python'], ['py', '-3']] : [['python3.12'], ['python3']];
    const choice = options.find(valid);
    if (!choice) throw Error('Install Python 3.12+ or use npm run setup -- --extension-only');
    run(choice[0], [...choice.slice(1), '-m', 'venv', '.venv'], service);
  }
  if (!valid([python])) throw Error('Check services/jobs-radar/.venv (Python 3.12+ required).');
  if (read(stamp) === key) return;
  run(python, ['-m', 'pip', 'install', '--disable-pip-version-check', '-q',
    '-r', 'requirements-lock.txt', '-e', '.[dev]'], service);
  run(python, ['-m', 'pip', 'check'], service);
  writeFileSync(stamp, key);
}

function setupClient(dir, inputs, ready) {
  const stamp = dir + '/node_modules/.jobs-';
  const key = fingerprint(dir, ['package.json', 'package-lock.json']);
  if (read(stamp + 'deps') !== key || !existsSync(dir + '/node_modules/@agile-avocation/ui-pro/package.json')) {
    npm(dir, 'ci', '--include=dev', '--no-audit', '--no-fund');
    writeFileSync(stamp + 'deps', key);
  }
  const buildKey = () => fingerprint(dir, [...inputs, 'package*.json', 'scripts/*.mjs']);
  if (read(stamp + 'build') === buildKey() && ready()) {
    console.log(dir + ' is up to date');
    return;
  }
  npm(dir, 'run', 'build');
  if (!ready()) throw Error('Incomplete build in ' + dir);
  writeFileSync(stamp + 'build', buildKey());
}

function extensionReady() {
  const dist = ext + '/dist/';
  return ['source', 'src/custom', 'services/jobs-radar/contracts'].every(name =>
    existsSync(dist + name) && realpathSync(dist + name) === realpathSync(name.startsWith('services/') ? name : ext + '/' + name))
    && ['manifest.json', 'custom/popup.js', 'custom/console.js', 'custom/popup.css', 'custom/review-ui.js',
      'custom/diagnostics-ui.js', 'startup/load-content.js', 'src/pdf-lib.js', 'src/date-fns.js']
      .every(file => existsSync(dist + file));
}

try {
  if (Number(process.versions.node.split('.')[0]) < 24) throw Error('Install Node.js 24 or newer.');
  run(process.execPath, [service + '/deploy/check_clients.mjs', '--restore']);
  // Regenerate before comparing inputs. The writers leave unchanged files alone.
  run(process.execPath, [ext + '/scripts/generate-contracts.mjs']);
  setupClient(ext, ['source/**/*.js', 'src/**/*'], extensionReady);
  console.log('Chrome → Load unpacked / Reload when safe: ' + resolve(ext, 'dist'));
  if (!extensionOnly) {
    pythonSetup();
    run(process.execPath, [service + '/scripts/build-profile-contract.mjs', '--target=web']);
    run(process.execPath, [web + '/scripts/build-response-contract.mjs']);
    setupClient(web, ['src/**/*', 'index.html', 'vite.config.*', 'tsconfig*.json', '../contracts/**/*', '../config/brand.json'],
      () => ['index.html', 'manage/index.html', 'board.js', 'board.css'].every(file =>
        existsSync(service + '/jobs_radar/static/' + file)));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
