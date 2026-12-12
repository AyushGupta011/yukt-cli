import assert from 'node:assert/strict';
import { slugify } from './slugify.js';

assert.equal(slugify('Hello World!'), 'hello-world');
assert.equal(slugify('  Yukt CLI v2  '), 'yukt-cli-v2');
console.log('03-write-helper tests passed');
