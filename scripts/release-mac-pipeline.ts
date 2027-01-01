import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'

export type StaleBridgeCheckResult = {
  count: number
  lines: string[]
}

export type SymbolCheckResult = {
  binaryPath: string
  checked: string[]
  missing: string[]
}

function execCapture(
  cmd: string,
  args: readonly string[],
  cwd?: string,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise(resolvePromise => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => {
      stdout += String(chunk)
    })
    child.stderr.on('data', chunk => {
      stderr += String(chunk)
    })
    child.on('error', err => {
      resolvePromise({ exitCode: 1, stdout, stderr: err.message })
    })
    child.on('close', code => {
      resolvePromise({ exitCode: code ?? 1, stdout, stderr })
    })
  })
}

async function execStreaming(
  cmd: string,
  args: readonly string[],
  cwd?: string,
): Promise<number> {
  return new Promise(resolvePromise => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: 'inherit',
      env: process.env,
    })
    child.on('close', code => resolvePromise(code ?? 1))
    child.on('error', () => resolvePromise(1))
  })
}

export async function checkStaleBridgeProcesses(): Promise<StaleBridgeCheckResult> {
  const res = await execCapture('ps', ['aux'])
  if (res.exitCode !== 0) {
    return { count: 0, lines: [] }
  }
  const lines = res.stdout
    .split(/\r?\n/)
    .filter(line => line.includes('app-bridge.mjs') && !line.includes('grep'))
  return { count: lines.length, lines }
}

export async function verifyAppBundleSymbols(
  appPath: string = 'dist/openclaude-app/flutter/macos/MemexForge.app',
  requiredSymbols: readonly string[] = [
    'gpt-6.3-astra',
    'com.openclaude.memexforge.api-keys',
  ],
): Promise<SymbolCheckResult> {
  const binaryPath = `${appPath}/Contents/Frameworks/App.framework/App`
  if (!existsSync(binaryPath)) {
    return { binaryPath, checked: [...requiredSymbols], missing: [...requiredSymbols] }
  }
  const res = await execCapture('strings', [binaryPath])
  const missing = requiredSymbols.filter(symbol => !res.stdout.includes(symbol))
  return { binaryPath, checked: [...requiredSymbols], missing }
}

async function runPipeline(checkOnly: boolean): Promise<number> {
  console.log(`[release:mac] Starting standardized macOS pipeline (checkOnly=${checkOnly})`)

  const stale = await checkStaleBridgeProcesses()
  if (stale.count > 0) {
    console.log(`[release:mac] WARNING: detected ${stale.count} running app-bridge.mjs process(es).`)
    for (const line of stale.lines.slice(0, 5)) {
      console.log(`  - ${line.slice(0, 140)}`)
    }
  } else {
    console.log('[release:mac] PASS no stale app-bridge processes detected')
  }

  const steps: Array<{ label: string; cmd: string; args: string[]; cwd?: string }> = [
    { label: 'TypeScript typecheck', cmd: 'bun', args: ['run', 'typecheck'] },
    {
      label: 'Offline Coding Agent benchmark',
      cmd: 'bun',
      args: ['run', 'eval:benchmark', '--', '--mode', 'offline', '--out', 'reports/benchmark-baseline'],
    },
    {
      label: 'Flutter analyze',
      cmd: 'flutter',
      args: ['analyze'],
      cwd: 'app/flutter_openclaude',
    },
    {
      label: 'Flutter test',
      cmd: 'flutter',
      args: ['test'],
      cwd: 'app/flutter_openclaude',
    },
  ]

  for (const step of steps) {
    console.log(`[release:mac] Running: ${step.label}`)
    const code = await execStreaming(step.cmd, step.args, step.cwd)
    if (code !== 0) {
      console.error(`[release:mac] FAIL ${step.label} (exit ${code})`)
      return code
    }
    console.log(`[release:mac] PASS ${step.label}`)
  }

  if (checkOnly) {
    console.log('[release:mac] All pre-release checks passed.')
    return 0
  }

  const buildCode = await execStreaming('bun', ['run', 'package:app', '--', '--target', 'macos'])
  if (buildCode !== 0) return buildCode

  const smokeCode = await execStreaming('bun', ['run', 'smoke:app'])
  if (smokeCode !== 0) return smokeCode

  const symbols = await verifyAppBundleSymbols()
  if (symbols.missing.length > 0) {
    console.error(`[release:mac] FAIL missing binary symbols: ${symbols.missing.join(', ')}`)
    return 1
  }
  console.log(`[release:mac] PASS binary symbols verified (${symbols.checked.join(', ')})`)

  await mkdir('dist/release/dmg-root', { recursive: true })
  const dmgCode = await execStreaming('sh', [
    '-c',
    'rm -rf dist/release && mkdir -p dist/release/dmg-root && cp -R dist/openclaude-app/flutter/macos/MemexForge.app dist/release/dmg-root/MemexForge.app && ln -s /Applications dist/release/dmg-root/Applications && hdiutil create -volname MemexForge -srcfolder dist/release/dmg-root -ov -format UDZO dist/release/MemexForge-mac.dmg && shasum -a 256 dist/release/MemexForge-mac.dmg',
  ])
  return dmgCode
}

if (import.meta.main) {
  const checkOnly = process.argv.includes('--check-only')
  process.exitCode = await runPipeline(checkOnly)
}
