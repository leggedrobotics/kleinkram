import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    isBelowMinimum,
    isNewerVersion,
} from '../src/services/client-version.ts';

test('should compare versions part by part and ignore a .dev suffix', () => {
    assert.equal(isNewerVersion('0.71.0', '0.70.9'), true);
    assert.equal(isNewerVersion('0.70.10', '0.70.9'), true);
    assert.equal(isNewerVersion('0.70.0', '0.70.0.dev'), false);
    assert.equal(isNewerVersion('0.69.0', '0.70.0'), false);
});

test('should reject the page only if its build is older than the minimum', () => {
    assert.equal(isBelowMinimum('0.66.9', '0.67.0'), true);
    assert.equal(isBelowMinimum('0.67.0', '0.67.0'), false);
    assert.equal(isBelowMinimum('0.67.0.dev', '0.67.0'), false);
    assert.equal(isBelowMinimum('0.70.0', '0.67.0'), false);
});

test('if the API sends no minimum, should keep the page', () => {
    assert.equal(isBelowMinimum('0.1.0', undefined), false);
});
