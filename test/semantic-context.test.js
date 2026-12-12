import test from 'node:test';
import { semanticWitness } from './semantic-context-witness.mjs';

test('a replacement uses the selected current requirement and resolves the carried finding',async()=>{
  await semanticWitness(false);
});

test('a correctly acknowledged superseded requirement fails on the actual replacement source',async()=>{
  await semanticWitness(true);
});
