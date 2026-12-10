import assert from 'node:assert/strict';
import { greet, farewell } from './greet.js';

assert.equal(greet('Yukt'), 'Hello, Yukt!');
assert.equal(farewell('Yukt'), 'Goodbye, Yukt!');
console.log('02-add-feature tests passed');
