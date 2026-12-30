import test from 'node:test'
import { walkthrough } from './helpers/linked-walkthrough.mjs'

test('linked views share records, protect other windows and undo selected changes after restart', () =>
  walkthrough())
