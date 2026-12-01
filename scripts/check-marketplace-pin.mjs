import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { checkPinPublished } from './plugin-release.mjs';

// `node scripts/check-marketplace-pin.mjs`: fails while the marketplace on main pins a plugin tag GitHub does not have.
// Run on main only (.github/workflows/marketplace-pin.yml): a release pull request pins its tag before the tag exists.
try {
  const remoteTags = execFileSync('git', ['ls-remote', '--tags', 'origin'], { encoding: 'utf8' });
  checkPinPublished(JSON.parse(readFileSync('.claude-plugin/marketplace.json', 'utf8')), remoteTags);
  console.log('The marketplace pins a published plugin tag.');
} catch (error) {
  console.error(`check-marketplace-pin: ${error.message}`);
  process.exit(1);
}
