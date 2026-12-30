import test from 'node:test'
import assert from 'node:assert/strict'
import { gradeFiles } from '../scripts/coding-cases.mjs'
import { trial } from '../scripts/parallel/inbox.mjs'

const { files, parts, check } = trial
const selection = `function valid(ids) {
  return Array.isArray(ids) && ids.length>=1 && ids.length<=25 && new Set(ids).size === ids.length &&
    Array.from(ids).every(id=>typeof id==='string' && id.trim() && id.length <= 256)
}
`
const reference = {
  'validation.mjs':
    files['validation.mjs'] +
    `
export function elapsedMs(a,b) {
  if (Number.isSafeInteger(a) && Number.isSafeInteger(b) && a>0 && b>=a) return b-a
}
`,
  'message-receipt.mjs': files['message-receipt.mjs']
    .replace('import { check }', 'import { check, elapsedMs }')
    .replace('  return {\n    id:', '  const row = {\n    id:')
    .replace(
      /}\s*$/,
      `
  const delivery=elapsedMs(row.sentAt,row.receivedAt)
  const handling=elapsedMs(row.receivedAt,row.actedAt)
  if(delivery!==undefined) row.deliveryMs=delivery
  if(handling!==undefined) row.handlingMs=handling
  return row
}
${selection}
export function receiptBatch(p,sender,ids){
  check(valid(ids),'Invalid IDs')
  return ids.flatMap(id=>{try{return [messageReceipt(p,sender,{id})]}catch{return []}})
}
`,
    ),
  'group-report.mjs':
    files['group-report.mjs'] +
    selection +
    `
export function receiptSummary(ids,rows){
  if(!valid(ids)||!Array.isArray(rows)) return
  let at=-1
  const summary={sent:0,received:0,acted:0,unavailable:ids.length-rows.length,maxDeliveryMs:null,maxHandlingMs:null}
  function add(key,value){
    if(Number.isSafeInteger(value)&&value>=0)summary[key]=Math.max(0,summary[key],value)
  }
  for(const row of rows){
    if (!row || typeof row!=='object' || Array.isArray(row) || !['sent','received','acted'].includes(row.state))return
    const i=ids.indexOf(row.id)
    if(i<=at)return
    at=i
    summary[row.state]++
    if(row.state!=='sent')add('maxDeliveryMs',row.deliveryMs)
    if(row.state==='acted')add('maxHandlingMs',row.handlingMs)
  }
  return summary
}
`,
  'completion-text.mjs':
    files['completion-text.mjs'] +
    `
import {receiptSummary} from './group-report.mjs'
export function receiptText(ids,rows){
  const s=receiptSummary(ids,rows)
  if(!s)return
  const ms=n=>n===null?'-':n+'ms'
  return ['Sent '+s.sent,'Received '+s.received,'Acted '+s.acted,'Unavailable '+s.unavailable,
    'Max delivery '+ms(s.maxDeliveryMs),'Max handling '+ms(s.maxHandlingMs)].join(' | ')
}
`,
}

test('receipt and report work can run in parallel and both are needed to deliver the feature', () => {
  for (const part of parts) {
    const partial = { ...files }
    for (const file of part.edit) partial[file] = reference[file]
    assert.equal(gradeFiles(files, part.test).ok, false)
    assert.equal(gradeFiles(partial, part.test).ok, true)
    assert.equal(gradeFiles(partial, check).ok, false)
    assert.equal(gradeFiles(reference, part.test).ok, true)
  }
  assert.equal(gradeFiles(files, check).ok, false)
  assert.ok(gradeFiles(reference, check).ok)
})
