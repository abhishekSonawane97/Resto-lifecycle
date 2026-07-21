/**
 * Install a pre-push hook running the same pipeline CI runs.
 *
 * CI is the authority (gate 0.1); this just moves the feedback earlier so a
 * red build is caught before it reaches the remote. Skippable with
 * `git push --no-verify` when you genuinely need to push a WIP branch.
 */
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const hookDir = join(process.cwd(), '.git', 'hooks');

if (!existsSync(join(process.cwd(), '.git'))) {
  console.log('not a git repository — skipping hook install');
  process.exit(0);
}

mkdirSync(hookDir, { recursive: true });

const hook = `#!/bin/sh
# Managed by scripts/install-hooks.mjs — do not edit by hand.
echo "pre-push: running pnpm verify (skip with --no-verify)"
pnpm verify || {
  echo ""
  echo "✗ verify failed — push aborted."
  echo "  Fix it, or use 'git push --no-verify' for a WIP branch."
  exit 1
}
`;

const path = join(hookDir, 'pre-push');
writeFileSync(path, hook);
chmodSync(path, 0o755);

console.log('✓ pre-push hook installed');
