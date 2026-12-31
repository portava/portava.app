#!/usr/bin/env node
// Compare two ARM64 release APKs, or their extracted lib/arm64-v8a directories.
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Built by this app's CMake project or the vendored Rust module.
export const libraries = [
  'libappmodules.so',
  'libexpo_openmls.so',
  'libreact_codegen_RNCSlider.so',
  'libreact_codegen_reactnativekeyboardcontroller.so',
  'libreact_codegen_rnscreens.so',
  'libreact_codegen_rnsvg.so',
  'libreact_codegen_safeareacontext.so',
];

function readLibrary(source, name) {
  const bytes = statSync(source).isDirectory()
    ? readFileSync(join(source, name))
    : execFileSync('unzip', ['-p', source, `lib/arm64-v8a/${name}`], { maxBuffer: 128 * 1024 * 1024 });
  // ELF64, little endian, ET_DYN, EM_AARCH64. Reject truncated inputs and
  // comparisons of the wrong ABI, even if both files are identical.
  if (bytes.length < 64 || bytes.toString('latin1', 0, 6) !== '\x7fELF\x02\x01' ||
      bytes.readUInt16LE(16) !== 3 || bytes.readUInt16LE(18) !== 183) {
    throw new Error(`Expected an ARM64 shared library for ${name}`);
  }
  return bytes;
}

export function compareLibraries(left, right) {
  const a = realpathSync(left);
  const b = realpathSync(right);
  if (a === b) throw new Error('Supply two independent builds');
  const problems = [];
  for (const name of libraries) {
    const x = readLibrary(a, name);
    const y = readLibrary(b, name);
    // Equal bytes can still contain the same developer's home directory.
    const leaks = ['/Users/', '/home/', '/.cargo/registry/', '/private/var/folders/'].some(prefix =>
      x.includes(prefix) || y.includes(prefix));
    if (leaks) problems.push(`${name} contains a local build path`);
    if (!x.equals(y)) problems.push(`${name} differs`);
  }
  if (problems.length) throw new Error(problems.join('\n'));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: check-android-native-paths.mjs <build-a> <build-b>');
    compareLibraries(process.argv[2], process.argv[3]);
    console.log(`All ${libraries.length} native libraries match byte for byte.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
