// Exit 1 with a clear message when Node.js is older than the Composer toolchain needs
// (Vite 8 and Vitest 5 require 22.12+). Used by start.bat; an optional argument
// overrides the version for tests: `node check-node.mjs 20.11.0`.
const MIN = [22, 12];
const version = (process.argv[2] || process.versions.node).replace(/^v/, '');
const [major, minor] = version.split('.').map((x) => parseInt(x, 10) || 0);
if (major < MIN[0] || (major === MIN[0] && minor < MIN[1])) {
  console.log(`  [ERROR] Node.js ${version} is too old: the Composer needs Node.js ${MIN.join('.')}+ (Vite 8, Vitest 5).`);
  console.log('          Update from https://nodejs.org/ (LTS) or: winget upgrade OpenJS.NodeJS.LTS');
  process.exit(1);
}
