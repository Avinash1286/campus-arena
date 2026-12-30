// Use the local environment from npm, even in a fresh terminal. CI uses its configured Python.
const {existsSync} = require('node:fs');
const {join} = require('node:path');
const {spawnSync} = require('node:child_process');
const windows = process.platform === 'win32';
const local = join(__dirname, '..', '.venv', windows ? 'Scripts/python.exe' : 'bin/python');
const args = process.argv.slice(2);
const options = {stdio: 'inherit'};
const useLocal = existsSync(local);
let child = spawnSync(useLocal ? local : 'python', args, options);
// Some Unix installs only have python3. Windows also ships the py launcher.
if (!useLocal && child.error?.code === 'ENOENT') {
  child = windows ? spawnSync('py', ['-3', ...args], options) : spawnSync('python3', args, options);
}
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
