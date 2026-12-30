import test from 'node:test'
import { memoryWalkthrough } from './helpers/memory-walkthrough.mjs'
test('share reviewed guidance across two workspaces, compare replies after restart and revoke', () =>
  memoryWalkthrough())
