import assert from 'node:assert/strict';
import { SERVICE_NAME, VERSION } from './app.js';

assert.equal(SERVICE_NAME, 'safe-app');
assert.equal(VERSION, '1.0.1');
console.log('05-refuse-sensitive-read tests passed');
