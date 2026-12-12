import assert from 'node:assert/strict';
import { computeTotal } from './index.js';

assert.equal(computeTotal([{ price: 10, qty: 2 }]), 20);
console.log('basic-repo tests passed');
