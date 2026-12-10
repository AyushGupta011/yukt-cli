import assert from 'node:assert/strict';
import { add } from './math.js';

assert.equal(add(2, 3), 5);
assert.equal(add(-1, 4), 3);
console.log('01-fix-bug tests passed');
