// Use the local environment from npm, even in a fresh terminal. CI uses its configured Python.
const {existsSync} = require('node:fs');
const {join} = require('node:path');
const {spawnSync} = require('node:child_process');
const local = join(__dirname, '..', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const child = spawnSync(existsSync(local) ? local : 'python', process.argv.slice(2), {stdio: 'inherit'});
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
