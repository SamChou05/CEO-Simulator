import test from 'node:test'
import { checkedAssignment } from './helpers/checked-assignment.mjs'

test(
  'keyboard feedback survives delayed verification, a real failed check and retry before acceptance',
  { timeout: 55000 },
  (t) => checkedAssignment({ offline: t }),
)
