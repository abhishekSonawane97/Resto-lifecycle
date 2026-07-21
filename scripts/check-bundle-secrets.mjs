/**
 * Fail the build if a secret reached a client bundle.
 *
 * ARCHITECTURE.md §25 T7.8 — the `service_role` key bypasses RLS entirely.
 * One leaked into a bundle is a total compromise of every tenant, so this is
 * wired up in Phase 0.1 rather than waiting for the Phase 5 hardening gate.
 *
 * Gate 5.1 W-08 additionally requires a NEG proof: plant a key, watch this
 * fail, remove it.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const APPS = ['customer', 'staff', 'admin'];

const PATTERNS = [
  {
    name: 'supabase service_role JWT',
    // A Supabase JWT payload with "role":"service_role", base64url-encoded.
    re: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/g,
    verify: (match) => {
      const payload = match.split('.')[1];
      if (!payload) return false;
      try {
        const json = Buffer.from(payload, 'base64url').toString('utf8');
        return /"role"\s*:\s*"service_role"/.test(json);
      } catch {
        return false;
      }
    },
  },
  { name: 'literal service_role reference', re: /service_role/g },
  { name: 'SUPABASE_SERVICE_ROLE env name', re: /SUPABASE_SERVICE_ROLE\w*/g },
  { name: 'private key block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
];

function* walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      yield* walk(full);
    } else {
      yield full;
    }
  }
}

const findings = [];

for (const app of APPS) {
  const dist = join('apps', app, 'dist');
  for (const file of walk(dist)) {
    if (!/\.(js|mjs|cjs|css|html|map|json)$/.test(file)) continue;
    const content = readFileSync(file, 'utf8');
    for (const { name, re, verify } of PATTERNS) {
      for (const match of content.match(re) ?? []) {
        if (verify && !verify(match)) continue;
        findings.push({ file, name, sample: match.slice(0, 40) });
      }
    }
  }
}

if (findings.length > 0) {
  console.error('\n✗ SECRET DETECTED IN CLIENT BUNDLE — build blocked\n');
  for (const f of findings) {
    console.error(`  ${f.file}\n    ${f.name}: ${f.sample}…\n`);
  }
  console.error('See ARCHITECTURE.md §25 T7.8.\n');
  process.exit(1);
}

console.log('✓ no secrets found in client bundles');
