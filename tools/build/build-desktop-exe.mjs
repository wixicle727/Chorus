/**
 * Build the single-file desktop app.
 *
 * `ChorusDesktop.exe` is the WPF shell with the whole runtime inside it: the
 * self-contained engine (the same Chorus.exe that build-exe.mjs produces), the
 * tray helper scripts and the icons. The first launch unpacks them under
 * `data\app\` beside the exe, so the folder the app ships in stays empty apart
 * from `data\`.
 *
 *   node tools/build/build-desktop-exe.mjs
 *
 * Output: `dist\ChorusDesktop.exe`.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const BUILD = path.join(ROOT, 'build');
const SHELL = path.join(ROOT, 'shell-src');
const STAGE = path.join(SHELL, '.runtime-stage');
const ZIP = path.join(SHELL, 'runtime.zip');
const OUT = path.join(ROOT, 'dist');

function log(message) {
  console.log(`  ${message}`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.status !== 0) {
    throw new Error(`${command} exited with ${result.status ?? result.signal}`);
  }
}

/** One small zip of the whole runtime, so the shell can carry it as a resource. */
function zipDirectory(source, target) {
  const script = [
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    `[System.IO.Compression.ZipFile]::CreateFromDirectory('${source}','${target}',` +
      '[System.IO.Compression.CompressionLevel]::Optimal, $false)',
  ].join('; ');
  run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script]);
}

try {
  // ---------------------------------------------------------------- 1. engine --
  log('building the self-contained engine');
  run('node', [path.join(HERE, 'build-exe.mjs')]);
  const engine = path.join(BUILD, 'Chorus', 'Chorus.exe');
  if (!fs.existsSync(engine)) throw new Error(`engine missing: ${engine}`);

  // ---------------------------------------------------------------- 2. stage ---
  log('staging the runtime bundle');
  fs.rmSync(STAGE, { recursive: true, force: true });
  fs.mkdirSync(STAGE, { recursive: true });
  fs.copyFileSync(engine, path.join(STAGE, 'ChorusDesktop.exe'));
  for (const folder of ['launcher', 'assets']) {
    fs.cpSync(path.join(ROOT, folder), path.join(STAGE, folder), { recursive: true });
  }

  fs.rmSync(ZIP, { force: true });
  zipDirectory(STAGE, ZIP);
  log(`runtime bundle: ${(fs.statSync(ZIP).size / 1048576).toFixed(1)} MB`);

  // ---------------------------------------------------------------- 3. publish --
  log('publishing the shell as one executable');
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  run('dotnet', [
    'publish', SHELL,
    '-c', 'Release',
    '-r', 'win-x64',
    '--self-contained', 'true',
    '-p:PublishSingleFile=true',
    '-p:IncludeNativeLibrariesForSelfExtract=true',
    '-p:EnableCompressionInSingleFile=true',
    '-p:DebugType=None',
    '-p:DebugSymbols=false',
    '-o', OUT,
  ]);

  const shellExe = path.join(OUT, 'ChorusDesktopShell.exe');
  if (!fs.existsSync(shellExe)) throw new Error('publish produced no shell executable');
  const finalExe = path.join(OUT, 'ChorusDesktop.exe');
  fs.renameSync(shellExe, finalExe);

  // Anything the publish emitted beside the exe is a leftover we do not want in the
  // release folder: the point of this build is one file.
  for (const name of fs.readdirSync(OUT)) {
    if (name === 'ChorusDesktop.exe') continue;
    fs.rmSync(path.join(OUT, name), { recursive: true, force: true });
  }

  const sizeMb = (fs.statSync(finalExe).size / 1048576).toFixed(1);
  console.log('');
  log(`done: dist\\ChorusDesktop.exe (${sizeMb} MB)`);
} finally {
  fs.rmSync(STAGE, { recursive: true, force: true });
  fs.rmSync(ZIP, { force: true });
}
