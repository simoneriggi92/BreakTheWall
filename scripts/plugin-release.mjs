import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/**
 * The Claude Code plugin as a release publishes it (#107): built on a `v<version>` tag, written to the orphan `plugin`
 * branch and tagged `plugin-v<version>`, the tag `.claude-plugin/marketplace.json` on main pins. The release job in
 * .github/workflows/release.yml runs these through scripts/pack-plugin.mjs.
 */
export const PLUGIN_NAME = 'break-the-wall';
// A full https URL, not the `github` owner/repo shorthand: Claude Code clones the shorthand over SSH when a key for
// github.com looks configured, with StrictHostKeyChecking on, so a machine that never accepted GitHub's host key failed
// the install with "Host key verification failed". The repository is public, so https needs no credentials.
export const PLUGIN_GIT_URL = 'https://github.com/simoneriggi92/BreakTheWall.git';
// The release tag `v<version>` writes the plugin tag `plugin-v<version>`.
const PLUGIN_TAG_PREFIX = 'plugin-';

/** `v0.6.0` → `plugin-v0.6.0`. The release tag, package.json, plugin.json and the server's own version are one. */
export function pluginTag(releaseTag, packageVersion) {
  const version = /^v(.+)$/.exec(releaseTag)?.[1];
  if (!version) throw new Error(`A release tag is v<version>; got ${releaseTag}.`);
  if (version !== packageVersion) throw new Error(`The tag ${releaseTag} names ${version}, package.json ${packageVersion}: they move together.`);
  return { version, tag: `${PLUGIN_TAG_PREFIX}${releaseTag}` };
}

/**
 * The marketplace's entry must pin the tag this release writes. A release whose tag main does not pin would leave
 * every new install on the older plugin, so the release stops instead: bump the pin with the version.
 */
function marketplaceEntry(marketplace) {
  const entry = marketplace?.plugins?.find?.(plugin => plugin?.name === PLUGIN_NAME);
  if (!entry) throw new Error(`.claude-plugin/marketplace.json lists no ${PLUGIN_NAME} plugin.`);
  return entry;
}

export function checkMarketplacePin(marketplace, tag) {
  const { source } = marketplaceEntry(marketplace);
  if (source?.source !== 'url' || source.url !== PLUGIN_GIT_URL) throw new Error(`The marketplace's ${PLUGIN_NAME} entry must come from { "source": "url", "url": "${PLUGIN_GIT_URL}" }.`);
  if (source.ref !== tag) throw new Error(`The marketplace pins ${source.ref ?? 'no ref'}, this release writes ${tag}: move the pin with package.json's version.`);
}

/**
 * The tag the marketplace on main pins must exist on GitHub, or every new install fails with "Remote branch … not
 * found". The pin moves in the release pull request, before its tag (see checkMarketplacePin), so main is wrong until
 * the `v<version>` tag is pushed and the release job writes the plugin tag; 1.0.0 stayed that way for days after its
 * announcement. `remoteTags` is what `git ls-remote --tags origin` prints.
 */
export function checkPinPublished(marketplace, remoteTags) {
  const ref = marketplaceEntry(marketplace).source?.ref;
  if (!ref) throw new Error(`.claude-plugin/marketplace.json pins no ref for ${PLUGIN_NAME}.`);
  const tags = new Set(remoteTags.split(/\r?\n/).map(line => line.split('\t')[1]).filter(Boolean));
  if (!tags.has(`refs/tags/${ref}`)) {
    const releaseTag = ref.slice(PLUGIN_TAG_PREFIX.length);
    throw new Error(`The marketplace pins ${ref}, which is not on GitHub, so every install fails: push the ${releaseTag} tag, or re-run its Release workflow if it failed, and the release job writes ${ref}.`);
  }
}

/**
 * The draft GitHub release a tag makes takes its title and notes from the version's CHANGELOG section (#130). The
 * first paragraph is the version's summary and becomes the title, unless the section starts with a heading or a list.
 * Checked on every pull request by the packing, so a version with no section fails before its tag is pushed.
 */
export function releaseNotes(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex(line => line.startsWith(`## [${version}]`));
  const rest = start === -1 ? [] : lines.slice(start + 1);
  const end = rest.findIndex(line => /^## \[/.test(line) || /^\[[^\]]+\]: /.test(line));
  const section = trimBlank(end === -1 ? rest : rest.slice(0, end));
  if (section.length === 0) throw new Error(`CHANGELOG.md has no section for ${version}: add it with the version.`);
  if (/^[#*-]/.test(section[0])) return { title: `Break the Wall v${version}`, notes: `${section.join('\n')}\n` };
  const blank = section.findIndex(line => line.trim() === '');
  const summary = blank === -1 ? section : section.slice(0, blank);
  const body = blank === -1 ? [] : section.slice(blank);
  return { title: summary.map(line => line.trim()).join(' ').replace(/\.$/, ''), notes: `${trimBlank(body).join('\n')}\n` };
}

function trimBlank(lines) {
  let from = 0;
  let to = lines.length;
  while (from < to && lines[from].trim() === '') from += 1;
  while (to > from && lines[to - 1].trim() === '') to -= 1;
  return lines.slice(from, to);
}

// Development files: the mod's tests run under `claude plugin test` in the repository, not in a person's session.
const LEFT_OUT = [/\.test\.ts$/, /^AGENTS\.md$/, /^tsconfig\.json$/, /^\.claude-plugin\/types(\/|$)/];
// Claude Code installs a plugin's Node dependencies when it finds a package manifest with a lockfile; the plugin is
// bundled so that nothing is installed on the person's machine.
const INSTALLS = [/(^|\/)package(-lock)?\.json$/, /(^|\/)(npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/, /(^|\/)node_modules(\/|$)/];
const BUILT = ['server/server.cjs', 'server/launcher.cjs', 'page/index.html'];

/** Every file under `dir`, as a path with forward slashes. */
function files(dir, prefix = '') {
  return readdirSync(join(dir, prefix), { withFileTypes: true }).flatMap(entry => {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? files(dir, path) : [path];
  });
}

/**
 * Copies the built plugin at `from` into the folder `to`, replacing what it held, as a release ships it: with the
 * license files beside it, and plugin.json given the release's version.
 */
export function packPlugin({ from, to, version, notices }) {
  const missing = BUILT.filter(file => !existsSync(join(from, file)));
  if (missing.length > 0) throw new Error(`The plugin is not built (${missing.join(', ')} missing): run npm run build:plugin first.`);
  const paths = files(from);
  const installs = paths.filter(path => INSTALLS.some(pattern => pattern.test(path)));
  if (installs.length > 0) throw new Error(`${installs[0]} would make Claude Code run an install step; the plugin ships bundled.`);

  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  for (const path of paths.filter(path => !LEFT_OUT.some(pattern => pattern.test(path)))) {
    mkdirSync(dirname(join(to, path)), { recursive: true });
    cpSync(join(from, path), join(to, path));
  }
  for (const file of notices) cpSync(file, join(to, basename(file)));

  const manifestPath = join(to, '.claude-plugin', 'plugin.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`);
}
