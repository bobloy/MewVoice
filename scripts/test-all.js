#!/usr/bin/env node
/**
 * Unified local test runner for MewVoice.
 *
 * Usage:
 *   node scripts/test-all.js
 *   node scripts/test-all.js --suite <all|client|desktop|worker|cargo>
 */

'use strict';

const { spawnSync } = require('child_process');
const { existsSync } = require('fs');
const { join, resolve } = require('path');

const root = resolve(__dirname, '..');
const args = process.argv.slice(2);
const suiteFlagIdx = args.indexOf('--suite');
const requested = suiteFlagIdx !== -1 && args[suiteFlagIdx + 1] ? args[suiteFlagIdx + 1] : 'all';

const env = { ...process.env };
if (process.platform === 'win32' && process.env.USERPROFILE) {
  const cargoBin = join(process.env.USERPROFILE, '.cargo', 'bin');
  if (existsSync(cargoBin) && !(env.PATH || '').toLowerCase().includes(cargoBin.toLowerCase())) {
    env.PATH = `${cargoBin};${env.PATH || ''}`;
  }
}

const SUITES = {
  client: [
    { cwd: join(root, 'client'), cmd: 'npm', args: ['run', 'lint'] },
    { cwd: join(root, 'client'), cmd: 'npm', args: ['test'] },
    { cwd: join(root, 'client'), cmd: 'npm', args: ['run', 'build'] },
  ],
  desktop: [
    { cwd: join(root, 'desktop'), cmd: 'npm', args: ['run', 'lint'] },
    { cwd: join(root, 'desktop'), cmd: 'npm', args: ['test'] },
    { cwd: join(root, 'desktop'), cmd: 'npm', args: ['run', 'build:web'] },
  ],
  worker: [
    { cwd: join(root, 'worker'), cmd: 'npm', args: ['run', 'lint'] },
    { cwd: join(root, 'worker'), cmd: 'npm', args: ['run', 'typecheck'] },
    { cwd: join(root, 'worker'), cmd: 'npm', args: ['test'] },
  ],
  cargo: [
    { cwd: root, cmd: 'cargo', args: ['test', '--manifest-path', 'desktop/src-tauri/Cargo.toml'] },
  ],
};

const selected = requested === 'all' ? Object.keys(SUITES) : [requested];
for (const name of selected) {
  if (!Object.hasOwn(SUITES, name)) {
    console.error(`Unknown suite "${name}". Expected one of: all, ${Object.keys(SUITES).join(', ')}`);
    process.exit(1);
  }
}

const results = [];
for (const name of selected) {
  console.log(`\n=== Suite: ${name} ===`);
  let ok = true;
  for (const step of SUITES[name]) {
    console.log(`> (${step.cwd}) ${step.cmd} ${step.args.join(' ')}`);
    const res = spawnSync(step.cmd, step.args, {
      cwd: step.cwd,
      env,
      stdio: 'inherit',
      shell: process.platform === 'win32' && step.cmd === 'npm',
    });
    if (res.status !== 0) {
      ok = false;
      console.error(`FAILED: ${step.cmd} ${step.args.join(' ')} (exit ${res.status})`);
      break;
    }
  }
  results.push({ name, ok });
}

console.log('\n=== Summary ===');
for (const r of results) {
  console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}`);
}

process.exit(results.every((r) => r.ok) ? 0 : 1);
