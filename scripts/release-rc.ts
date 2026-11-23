import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
if (args.some((arg) => arg !== '--dry-run' && arg !== '--browser=false')) {
  throw new Error('Usage: pnpm run release:rc [--dry-run] [--browser=false]');
}

const cwd = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8')) as {
  name: string;
  version: string;
  publishConfig?: { registry?: string };
};
manifest.name = `${manifest.name}-rc`;
const registry = manifest.publishConfig?.registry;
const registryArgs = registry ? ['--registry', registry] : [];

function publishedVersions(tag: string): string[] {
  const result = spawnSync(
    'npm',
    ['view', manifest.name, 'versions', '--json', '--prefer-online', '--tag', tag, ...registryArgs],
    { cwd, encoding: 'utf8' },
  );
  if (result.error) throw result.error;
  const output = JSON.parse(result.stdout || 'null') as
    string[] | { error: { code: string } } | null;
  if (result.status === 0 && (!output || Array.isArray(output))) return output ?? [];
  if (output && !Array.isArray(output) && output.error.code === 'E404') return [];
  throw new Error(result.stderr.trim() || `npm view exited with ${result.status ?? result.signal}`);
}

const versions = publishedVersions('latest');
if (versions.length === 0) versions.push(...publishedVersions('rc'));

const stable = /^([0-9]+)\.([0-9]+)\.([0-9]+)/.exec(manifest.version);
if (!stable) throw new Error(`Invalid SDK version: ${manifest.version}`);
const [base, major, minor, patch] = stable;
const target = versions.includes(base) ? `${major}.${minor}.${Number(patch) + 1}` : base;
if (versions.includes(target)) {
  throw new Error(
    `Update package.json before releasing: ${manifest.name}@${target} already exists`,
  );
}

const commit = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], {
  cwd,
  encoding: 'utf8',
}).trim();
manifest.version = `${target}-rc.g${commit}`;
console.log(`Preparing ${manifest.name}@${manifest.version}`);

// Let npm run prepack and determine which files belong in the package.
const [{ files }] = JSON.parse(
  execFileSync('npm', ['pack', '--dry-run', '--json', '--no-foreground-scripts'], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }),
) as [{ files: { path: string }[] }];
const staging = await mkdtemp(join(tmpdir(), 'fiber-lsp-sdk-rc-'));
try {
  for (const { path } of files) await cp(join(cwd, path), join(staging, path));
  await writeFile(join(staging, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const publish = spawnSync(
    'npm',
    ['publish', staging, '--tag', 'rc', '--ignore-scripts', ...registryArgs, ...args],
    { cwd, stdio: 'inherit' },
  );
  if (publish.error) throw publish.error;
  process.exitCode = publish.status ?? 1;
} finally {
  await rm(staging, { recursive: true, force: true });
}
