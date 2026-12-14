import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));

test('MV3 permissions stay limited to explicit page access and the side panel', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'sidePanel']);
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.content_scripts, undefined);
  assert.equal(manifest.action.default_popup, undefined);
  assert.equal(manifest.side_panel.default_path, 'panel.html');
  assert.equal(manifest.background.service_worker, 'background.js');
});

test('developer instructions match the locked Playwright version', () => {
  const read = file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  const version = JSON.parse(read('package.json')).devDependencies.playwright;
  assert.equal(JSON.parse(read('package-lock.json')).packages['node_modules/playwright'].version, version);
  for (const file of ['README.md', 'devpost/spec.md']) {
    assert.equal(read(file).match(/Playwright (\d+\.\d+\.\d+)/)?.[1], version, file);
  }
});
