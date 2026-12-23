#!/usr/bin/env node
// Keeps the version of every package and the CLI in lock-step.
//
//   node scripts/version.mjs bump [major|minor|patch]   (default: patch)
//   node scripts/version.mjs validate
//
// The root package.json holds the version; `bump` increments it and writes it
// into every file below, `validate` fails if any of them differs.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Replaces only the first match, so a nested "version" key stays untouched.
const packageJsonVersion = /("version"\s*:\s*")([^"]*)(")/;

/** Every `package.json` at the root, one level below it and in `packages/`, skipping hidden directories. */
function packageJsonFiles() {
    const inSubdirectories = (directory) =>
        readdirSync(join(root, directory), { withFileTypes: true })
            .filter(
                (entry) => entry.isDirectory() && !entry.name.startsWith('.'),
            )
            .map((entry) => join(directory, entry.name, 'package.json'))
            .filter((file) => existsSync(join(root, file)));
    return [
        'package.json',
        ...inSubdirectories('.'),
        ...inSubdirectories('packages'),
    ].map((file) => join(root, file));
}

/** A file that carries the version, and the pattern that finds it. */
function versionFiles() {
    return [
        ...packageJsonFiles().map((file) => ({
            file,
            pattern: packageJsonVersion,
        })),
        // The first `version = "..."` line is the one in [project].
        {
            file: join(root, 'cli/pyproject.toml'),
            pattern: /^(version\s*=\s*")([^"]*)(")/m,
        },
        // The example pins the images of the release it ships with.
        {
            file: join(root, 'self-hosting/.env.example'),
            pattern: /^(KLEINKRAM_VERSION=)(.*?)([ \t]*)$/m,
        },
    ];
}

function readVersion({ file, pattern }) {
    const match = readFileSync(file, 'utf8').match(pattern);
    if (!match) throw new Error(`No version found in ${relative(root, file)}`);
    return match[2].trim();
}

function writeVersion({ file, pattern }, version) {
    const data = readFileSync(file, 'utf8');
    if (!pattern.test(data))
        throw new Error(`No version found in ${relative(root, file)}`);
    writeFileSync(
        file,
        data.replace(
            pattern,
            (_, prefix, _old, suffix) => prefix + version + suffix,
        ),
    );
}

function increment(version, part) {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
    if (!match)
        throw new Error(
            `Cannot bump ${version}: not a major.minor.patch version`,
        );
    let [major, minor, patch] = match.slice(1).map(Number);
    if (part === 'major') [major, minor, patch] = [major + 1, 0, 0];
    else if (part === 'minor') [minor, patch] = [minor + 1, 0];
    else patch += 1;
    return `${major}.${minor}.${patch}`;
}

function rootVersion() {
    return readVersion({
        file: join(root, 'package.json'),
        pattern: packageJsonVersion,
    });
}

function bump(part = 'patch') {
    if (!['major', 'minor', 'patch'].includes(part)) {
        throw new Error(
            `Unknown version part "${part}": use major, minor or patch`,
        );
    }
    const version = increment(rootVersion(), part);
    for (const target of versionFiles()) {
        writeVersion(target, version);
        console.log(
            `Version bumped to ${version} in ${relative(root, target.file)}`,
        );
    }
}

function validate() {
    const version = rootVersion();
    console.log(`Checking all versions match ${version}`);
    let mismatches = 0;
    for (const target of versionFiles()) {
        const name = relative(root, target.file);
        const found = readVersion(target);
        if (found === version) {
            console.log(`Version in ${name} matches ${version}`);
        } else {
            console.error(
                `Version mismatch: ${name} has version ${found} instead of ${version}`,
            );
            mismatches += 1;
        }
    }
    if (mismatches > 0) process.exit(1);
}

const [command, ...args] = process.argv.slice(2);
try {
    if (command === 'bump') bump(...args);
    else if (command === 'validate') validate();
    else
        throw new Error(
            'Usage: node scripts/version.mjs bump [major|minor|patch] | validate',
        );
} catch (error) {
    console.error(error.message);
    process.exit(1);
}
