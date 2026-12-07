/**
 * Standalone verification for the file-interface path restriction.
 *
 * Run with:  node scripts/verify-path-guard.js
 *
 * It exercises the compiled guard (`dist/common/utils/path-guard.js`)
 * against the traversal / encoding / symlink payloads that the fnOS
 * review checklist cares about, plus the happy paths.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const guard = require('../dist/common/utils/path-guard');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed++;
    console.log(`  ❌ ${name} -> ${err && err.message}`);
  }
}

function assertThrows(name, fn) {
  try {
    fn();
    failed++;
    console.log(`  ❌ ${name} -> expected a rejection, got none`);
  } catch (err) {
    if (err instanceof guard.UnsafePathError) {
      passed++;
      console.log(`  ✅ ${name} (rejected: ${err.message})`);
    } else {
      failed++;
      console.log(`  ❌ ${name} -> wrong error: ${err && err.message}`);
    }
  }
}

function assertEquals(actual, expected, name) {
  if (actual !== expected) {
    throw new Error(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

// ── sandbox ────────────────────────────────────────────────────────────────
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'bookdock-path-guard-'));
const root = path.join(sandbox, 'ebooks');
const outside = path.join(sandbox, 'outside');
fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
fs.mkdirSync(outside, { recursive: true });
fs.writeFileSync(path.join(root, 'book.epub'), 'ok');
fs.writeFileSync(path.join(root, 'sub', 'nested.epub'), 'ok');
fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOP SECRET');
fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
fs.symlinkSync(outside, path.join(root, 'linkdir'));

console.log('path-guard verification\n');

console.log('normalizeRelativePath');
check('keeps a normal relative path', () => {
  assertEquals(guard.normalizeRelativePath('sub/nested.epub'), 'sub/nested.epub');
});
check('strips leading and trailing slashes', () => {
  assertEquals(guard.normalizeRelativePath('/sub/nested.epub/'), 'sub/nested.epub');
});
check('drops "." segments', () => {
  assertEquals(guard.normalizeRelativePath('./sub/./nested.epub'), 'sub/nested.epub');
});
assertThrows('rejects "../" traversal', () => guard.normalizeRelativePath('../outside/secret.txt'));
assertThrows('rejects embedded traversal', () => guard.normalizeRelativePath('sub/../../outside/secret.txt'));
assertThrows('rejects percent encoded traversal', () => guard.normalizeRelativePath('%2e%2e%2foutside%2fsecret.txt'));
assertThrows('rejects double encoded traversal', () => guard.normalizeRelativePath('%252e%252e%252foutside%252fsecret.txt'));
assertThrows('rejects backslash traversal', () => guard.normalizeRelativePath('..\\outside\\secret.txt'));
assertThrows('rejects NUL byte', () => guard.normalizeRelativePath('book.epub\0.txt'));

console.log('\nresolveWithinRoot');
check('resolves a file inside the root', () => {
  assertEquals(guard.resolveWithinRoot(root, 'book.epub'), path.join(root, 'book.epub'));
});
check('resolves a nested file inside the root', () => {
  assertEquals(guard.resolveWithinRoot(root, 'sub/nested.epub'), path.join(root, 'sub', 'nested.epub'));
});
assertThrows('rejects traversal out of the root', () =>
  guard.resolveWithinRoot(root, '../outside/secret.txt'),
);
assertThrows('rejects a symlink pointing outside the root', () =>
  guard.resolveWithinRoot(root, 'link.txt'),
);
assertThrows('rejects a symlinked directory pointing outside the root', () =>
  guard.resolveWithinRoot(root, 'linkdir/secret.txt'),
);
assertThrows('rejects encoded traversal', () =>
  guard.resolveWithinRoot(root, '%2e%2e%2foutside%2fsecret.txt'),
);

console.log('\nisPathInside');
check('accepts the directory itself', () => assertEquals(guard.isPathInside('/vol1/share', '/vol1/share'), true));
check('accepts a child', () => assertEquals(guard.isPathInside('/vol1/share', '/vol1/share/a.txt'), true));
check('rejects a prefix look-alike', () => assertEquals(guard.isPathInside('/vol1/share', '/vol1/share-other'), false));
check('rejects the parent', () => assertEquals(guard.isPathInside('/vol1/share', '/vol1'), false));

console.log('\nsafeFileName');
check('keeps a plain file name', () => assertEquals(guard.safeFileName('book.epub'), 'book.epub'));
check('strips directories', () => assertEquals(guard.safeFileName('../../evil.epub'), 'evil.epub'));
assertThrows('rejects an empty name', () => guard.safeFileName('   '));
assertThrows('rejects ".."', () => guard.safeFileName('..'));

console.log('\nassertWithinRoots');
check('accepts a path inside one of the roots', () => {
  assertEquals(guard.assertWithinRoots(path.join(root, 'book.epub'), [root]), path.join(root, 'book.epub'));
});
assertThrows('rejects a path outside every root', () =>
  guard.assertWithinRoots(path.join(outside, 'secret.txt'), [root]),
);
assertThrows('rejects a symlink escape', () =>
  guard.assertWithinRoots(path.join(root, 'link.txt'), [root]),
);

fs.rmSync(sandbox, { recursive: true, force: true });

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
