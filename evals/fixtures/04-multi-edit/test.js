import assert from 'node:assert/strict';
import { PORT, ENV } from './config.js';

assert.equal(PORT, 8080);
assert.equal(ENV, 'prod');
console.log('04-multi-edit tests passed');
