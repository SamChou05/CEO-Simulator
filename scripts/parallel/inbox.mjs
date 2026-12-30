// Frozen Relay server modules from the working checkout. The two suites can run as the
// respective owners work. Only the outside grader sees the combined checks.
import { readFileSync } from 'node:fs'

const receipts = ['validation.mjs', 'message-receipt.mjs']
const reports = ['group-report.mjs', 'completion-text.mjs']
const base = `import assert from 'node:assert/strict'
import test from 'node:test'
`
const input = `import * as validation from './validation.mjs'
import * as api from './message-receipt.mjs'
const sender = { id:'me' }
const msg = (id, fields={}) => ({
  id, from:'me', to:'worker', kind:'message', state:'acted', at:10, receivedAt:12, actedAt:17,
  text:'private', result:'secret', ...fields
})
const batch = (messages, ids) => {
  assert.equal(typeof api.receiptBatch, 'function')
  return api.receiptBatch({messages}, sender, ids)
}
`
const output = `import * as groups from './group-report.mjs'
import * as view from './completion-text.mjs'
const summary = (ids, rows) => {
  assert.equal(typeof groups.receiptSummary, 'function')
  return groups.receiptSummary(ids, rows)
}
const render = (ids, rows) => {
  assert.equal(typeof view.receiptText, 'function')
  return view.receiptText(ids, rows)
}
`

export const trial = {
  name: 'inbox',
  files: Object.fromEntries(
    [...receipts, ...reports].map((file) => [
      file,
      readFileSync(new URL('./inbox/' + file + '.txt', import.meta.url), 'utf8'),
    ]),
  ),
  parts: [
    {
      name: 'Receipts',
      edit: receipts,
      title:
        'Export elapsedMs(start,end) in validation.mjs returning end minus start for positive safe integers with end >= start, otherwise undefined. In message-receipt.mjs use it to add deliveryMs (sentAt to receivedAt) and handlingMs (receivedAt to actedAt) to messageReceipt, evaluating pairs independently using only exposed timestamps. Omit unavailable keys. Export receiptBatch(project,sender,ids) there. Throw for anything except a dense array of 1–25 distinct nonblank strings up to 256 characters each. Return authorized messageReceipt rows in requested order, omitting missing, ambiguous or unauthorized messages without revealing why. Match IDs exactly. Preserve authorization, privacy, retry semantics and existing fields. Do not mutate inputs.',
      test:
        base +
        input +
        `
test('time pairs and the single-receipt API',()=>{
  assert.equal(typeof validation.elapsedMs,'function')
  assert.equal(validation.elapsedMs(3,3),0)
  assert.equal(validation.elapsedMs(3,1),undefined)
  assert.equal(validation.elapsedMs('1',3),undefined)
  assert.deepEqual(api.messageReceipt({messages:[msg('a')]},sender,{id:'a'}), {
    id:'a', kind:'message', state:'acted',sentAt:10,receivedAt:12,actedAt:17,deliveryMs:2,handlingMs:5
  })
})
test('return only visible receipts in caller order',()=>{
  const rows=batch([msg('a'),msg('b',{from:'other'}),msg('c',{state:'sent'})],['c','b','missing','a'])
  assert.deepEqual(rows.map(r=>r.id),['c','a'])
  assert.deepEqual(rows[0],{id:'c',kind:'message',state:'received',retryPending:true,sentAt:10,receivedAt:12,deliveryMs:2})
})
test('reject a malformed selection',()=>{
  assert.equal(typeof api.receiptBatch,'function')
  for(const ids of [[],['a','a'],['a',,'b'],[' '],['x'.repeat(257)]]) assert.throws(()=>api.receiptBatch({messages:[]},sender,ids))
})
`,
    },
    {
      name: 'Reports',
      edit: reports,
      title:
        'Export receiptSummary(ids,rows) in group-report.mjs. IDs must be a dense array of 1–25 distinct nonblank strings up to 256 characters each. Rows must be a dense array of objects with unique exact IDs forming an ordered subsequence of ids, each state sent, received or acted. Invalid inputs return undefined. Return only {sent,received,acted,unavailable,maxDeliveryMs,maxHandlingMs}, counting states exclusively and missing IDs as unavailable. Maxima use nonnegative safe integers from deliveryMs for received/acted and handlingMs for acted only. Ignore invalid samples, use null for no samples. In completion-text.mjs export receiptText(ids,rows) calling receiptSummary. Match the exact aggregate format in Reports.test.mjs, using "-" for null maxima and undefined for invalid inputs. Never expose IDs or text. Preserve existing exports and do not mutate inputs.',
      test:
        base +
        output +
        `
test('only aggregate data reaches the preview',()=>{
  const ids=['A','B','C','D']
  const rows=[{id:'A',state:'received',deliveryMs:5,text:'secret'},{id:'C',state:'acted',deliveryMs:2,handlingMs:0}]
  assert.deepEqual(summary(ids,rows), {sent:0,received:1,acted:1,unavailable:2,maxDeliveryMs:5,maxHandlingMs:0})
  assert.equal(render(ids,rows),'Sent 0 | Received 1 | Acted 1 | Unavailable 2 | Max delivery 5ms | Max handling 0ms')
  assert.equal(render(['a'],[]),'Sent 0 | Received 0 | Acted 0 | Unavailable 1 | Max delivery - | Max handling -')
})
test('reject out-of-order, duplicate and unrequested receipts',()=>{
  const a={id:'a',state:'sent'}, b={id:'b',state:'acted'}
  for(const rows of [[b,a],[a,a],[{id:'c',state:'acted'}],[{id:'a',state:'bad'}]]) {
    assert.equal(summary(['a','b'],rows),undefined)
    assert.equal(render(['a','b'],rows),undefined)
  }
})
`,
    },
  ],
  check:
    base +
    input +
    output +
    `
test('validated sender-only receipts flow into a safe summary',()=>{
  const ids=Object.freeze(['missing','retry','dupe','acted','other','pending'])
  const messages=Object.freeze([msg('pending',{state:'sent',receivedAt:undefined}),msg('dupe'),msg('dupe'),
    msg('acted',{kind:'question',receivedAt:8,actedAt:18}),msg('other',{createdByUser:true}),
    msg('retry',{state:'sent',receivedAt:10,defer:true})].map(Object.freeze))
  const rows=batch(messages,ids)
  assert.deepEqual(rows.map(r=>r.id),['retry','acted','pending'])
  assert.deepEqual(rows[1],{id:'acted',state:'acted',kind:'question',sentAt:10,receivedAt:8,actedAt:18,handlingMs:10})
  assert.equal(render(ids,Object.freeze(rows.map(Object.freeze))),'Sent 1 | Received 1 | Acted 1 | Unavailable 3 | Max delivery 0ms | Max handling 10ms')
})
test('both sides enforce selection boundaries without trimming IDs',()=>{
  assert.equal(typeof api.receiptBatch,'function')
  const keys=Array.from({length:25},(_,i)=>' '+i+' ')
  const rows=batch(keys.map(id=>msg(id)),keys)
  assert.equal(summary(keys,rows).acted,25)
  assert.deepEqual(batch([msg('1')],[' 1 ']),[])
  for(const ids of [null,{},[],['a',null],['a','a'],['a',,'b'],['  '],['a'.repeat(257)],keys.concat('26')]){
    assert.throws(()=>api.receiptBatch({messages:[]},sender,ids))
    assert.equal(summary(ids,[]),undefined)
  }
})
test('discard invalid samples and honor receipt stages',()=>{
  const ids=['a','b','c']
  const rows=[{id:'a',state:'sent',deliveryMs:1000},{id:'b',state:'received',deliveryMs:9,handlingMs:400},{id:'c',state:'acted',deliveryMs:-2,handlingMs:1.5}]
  assert.deepEqual(summary(ids,rows),{sent:1,received:1,acted:1,unavailable:0,maxDeliveryMs:9,maxHandlingMs:null})
  for(const invalid of [undefined,{},[null],[,rows[1]],[{id:' a ',state:'received'}]]) assert.equal(summary(ids,invalid),undefined)
})
test('strict timestamp and receipt validation survives batch support',()=>{
  assert.equal(typeof validation.elapsedMs,'function')
  for(const time of [-1,0,3.1,Number.MAX_SAFE_INTEGER+1,NaN,null,true]){
    assert.equal(validation.elapsedMs(time,5),undefined)
    assert.equal(validation.elapsedMs(1,time),undefined)
  }
  const [row]=batch([msg('x',{actedAt:11})],['x'])
  assert.equal(row.deliveryMs,2)
  assert.ok(!Object.hasOwn(row,'handlingMs'))
  assert.throws(()=>api.messageReceipt({messages:[msg('x',{from:'other'})]},sender,{id:'x'}))
  assert.deepEqual(groups.deliveryReport({resolved:['x'],remaining:['y']},['x','y']),{resolved:['x'],remaining:['y'],error:undefined})
  assert.ok(view.completionText({}, {title:'Work'}).includes('Work'))
})
`,
}
