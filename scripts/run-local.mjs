#!/usr/bin/env node
// Clean-shutdown local dev & Firebase Emulator runner for MWA Web Project.
// Prevents orphaned Java/Node child processes holding localhost ports after Ctrl+C on Windows,
// and provides `node scripts/run-local.mjs stop` (`npm run stop:local`) to release MWA dev ports.

import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const PROJECT_ID = 'project-7a4fb531-414f-4ade-88e';

export const MWA_DEV_PORTS = Object.freeze({
  emulators: Object.freeze([4000, 4400, 4500, 5001, 8080, 9099, 9150]),
  'expenses-api': Object.freeze([5002]),
  local: Object.freeze([5174])
});

export const ALL_MWA_DEV_PORTS = Object.freeze([
  ...MWA_DEV_PORTS.emulators,
  ...MWA_DEV_PORTS['expenses-api'],
  ...MWA_DEV_PORTS.local
]);

const GRACEFUL_SHUTDOWN_MS = 3500;

export function buildTargetSpec(target, platform = process.platform) {
  const isWin = platform === 'win32';
  const firebaseBin = isWin ? 'firebase.cmd' : 'firebase';
  const npmBin = isWin ? 'npm.cmd' : 'npm';

  if (target === 'emulators') {
    return {
      command: firebaseBin,
      args: [
        'emulators:start',
        '--only',
        'auth,firestore,functions',
        '--config',
        'Centralised Calendar/firebase.json',
        '--project',
        PROJECT_ID
      ],
      env: {},
      ports: MWA_DEV_PORTS.emulators,
      label: 'Firebase Emulators (Auth, Firestore, Calendar Functions)'
    };
  }

  if (target === 'expenses-api') {
    return {
      command: firebaseBin,
      args: [
        'emulators:start',
        '--only',
        'functions',
        '--config',
        'Website/firebase.json',
        '--project',
        PROJECT_ID
      ],
      env: {
        FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080'
      },
      ports: MWA_DEV_PORTS['expenses-api'],
      label: 'Expenses API Functions Emulator (port 5002)'
    };
  }

  if (target === 'local') {
    return {
      command: npmBin,
      args: ['--prefix', 'Website', 'run', 'dev'],
      env: {
        VITE_USE_FIREBASE_EMULATORS: 'true'
      },
      ports: MWA_DEV_PORTS.local,
      label: 'Website Local Dev Server (port 5174)'
    };
  }

  throw new Error(
    `Unknown target "${String(target)}". Expected one of: emulators, expenses-api, local, stop.`
  );
}

export function isSafeStoppableProcess({ name = '', commandLine = '' } = {}) {
  const lowerName = String(name).toLowerCase();
  const lowerCmd = String(commandLine).toLowerCase();
  if (lowerName === 'java.exe' || lowerName === 'java') {
    return (
      lowerCmd.includes('cloud-firestore-emulator') ||
      lowerCmd.includes('firebase') ||
      lowerCmd.includes(PROJECT_ID)
    );
  }
  if (lowerName === 'node.exe' || lowerName === 'node') {
    return (
      lowerCmd.includes('firebase') ||
      lowerCmd.includes('vite') ||
      lowerCmd.includes('mwa-web-project') ||
      lowerCmd.includes('run-local.mjs')
    );
  }
  return false;
}

function killTree(pid, platform = process.platform) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return;
  if (platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      // Process may have already exited.
    }
    return;
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Process may have already exited.
  }
}

export function stopPorts(ports = ALL_MWA_DEV_PORTS, platform = process.platform) {
  const portList = Array.from(new Set(ports.map((p) => Number(p)).filter(Number.isInteger)));
  if (portList.length === 0) return [];

  const stopped = [];

  if (platform === 'win32') {
    const psScript = `
$ports = @(${portList.join(',')})
$conns = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $ports -contains $_.LocalPort }
$pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique
foreach ($p in $pids) {
  if ($p -eq $PID -or $p -eq ${process.pid}) { continue }
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $p" -ErrorAction SilentlyContinue
  if ($proc) {
    $obj = [PSCustomObject]@{ pid = [int]$p; name = [string]$proc.Name; commandLine = [string]$proc.CommandLine }
    $obj | ConvertTo-Json -Compress
  }
}
`;
    let out = '';
    try {
      out = execFileSync('powershell', ['-NoProfile', '-Command', psScript], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      });
    } catch {
      return stopped;
    }

    const lines = out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (const line of lines) {
      try {
        const info = JSON.parse(line);
        if (info?.pid && isSafeStoppableProcess(info)) {
          killTree(info.pid, platform);
          stopped.push(info);
        }
      } catch {
        // Ignore non-JSON lines.
      }
    }
    return stopped;
  }

  for (const port of portList) {
    try {
      const pidsOut = execFileSync('lsof', ['-ti', `tcp:${port}`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      });
      for (const rawPid of pidsOut.split(/\r?\n/).filter(Boolean)) {
        const pid = Number.parseInt(rawPid.trim(), 10);
        if (!Number.isInteger(pid) || pid === process.pid) continue;
        let cmdLine = '';
        let procName = '';
        try {
          procName = execFileSync('ps', ['-p', String(pid), '-o', 'comm='], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore']
          }).trim();
          cmdLine = execFileSync('ps', ['-p', String(pid), '-o', 'args='], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore']
          }).trim();
        } catch {
          continue;
        }
        if (isSafeStoppableProcess({ name: procName, commandLine: cmdLine })) {
          killTree(pid, platform);
          stopped.push({ pid, name: procName, commandLine: cmdLine });
        }
      }
    } catch {
      // No listener on this port.
    }
  }
  return stopped;
}

export function runTarget(target) {
  if (target === 'stop') {
    const stopped = stopPorts(ALL_MWA_DEV_PORTS);
    if (stopped.length === 0) {
      console.log('No running MWA local dev or emulator servers found.');
    } else {
      for (const p of stopped) {
        console.log(`Stopped ${p.name} (PID ${p.pid}).`);
      }
      console.log('All MWA local dev and emulator ports are now clear.');
    }
    return;
  }

  const spec = buildTargetSpec(target);
  const child = spawn(spec.command, spec.args, {
    stdio: 'inherit',
    env: { ...process.env, ...spec.env },
    shell: process.platform === 'win32'
  });

  let shuttingDown = false;
  let forceTimer = null;

  function forceCleanup(exitCode = 0) {
    if (forceTimer) {
      clearTimeout(forceTimer);
      forceTimer = null;
    }
    if (child.pid) killTree(child.pid);
    stopPorts(spec.ports);
    process.exit(exitCode);
  }

  function requestShutdown(signal) {
    if (shuttingDown) {
      console.log(`\nForce-stopping ${spec.label} and releasing ports...`);
      forceCleanup(0);
      return;
    }
    shuttingDown = true;
    console.log(`\nStopping ${spec.label} cleanly (${signal})...`);
    if (process.platform !== 'win32') {
      try {
        child.kill('SIGINT');
      } catch {
        // Ignore if already exited.
      }
    }
    forceTimer = setTimeout(() => {
      console.log(`Cleaning up remaining child processes for ${spec.label}...`);
      forceCleanup(0);
    }, GRACEFUL_SHUTDOWN_MS);
    forceTimer.unref?.();
  }

  process.on('SIGINT', () => requestShutdown('SIGINT'));
  process.on('SIGTERM', () => requestShutdown('SIGTERM'));

  child.on('exit', (code) => {
    if (forceTimer) clearTimeout(forceTimer);
    if (shuttingDown) {
      stopPorts(spec.ports);
      process.exit(0);
    }
    process.exit(code ?? 0);
  });

  child.on('error', (err) => {
    console.error(`Failed to start ${spec.label}:`, err.message);
    stopPorts(spec.ports);
    process.exit(1);
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const target = process.argv[2];
  try {
    runTarget(target);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
