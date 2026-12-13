import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { versionLabel, versionMismatch } from '../src/model/version.js';

describe('version identity', () => {
  it('labels with and without a build', () => {
    expect(versionLabel('0.2.0', 'abc1234')).toBe('0.2.0 (build abc1234)');
    expect(versionLabel('0.2.0', '')).toBe('0.2.0');
    expect(versionLabel('', '')).toBe('unknown');
  });

  it('warns only when the versions differ', () => {
    expect(versionMismatch({ version: '0.2.0', build: 'a' }, { version: '0.2.0', build: 'b' })).toBeNull();
    expect(versionMismatch({ version: '0.2.0' }, { version: '0.3.0' })).toMatch(/page is version 0\.2\.0, the server runs 0\.3\.0/);
    expect(versionMismatch({ version: '0.2.0' }, {})).toBeNull();
    expect(versionMismatch({ version: '0.2.0' }, { version: 'unknown' })).toBeNull();
  });

  it('package.json and pyproject.toml carry the same version', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
    const py = readFileSync(new URL('../../pyproject.toml', import.meta.url), 'utf8')
      .match(/^\[project\][^[]*?^version\s*=\s*"([^"]+)"/ms)[1];
    expect(pkg).toBe(py);
  });
});
