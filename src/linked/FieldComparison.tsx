import TextComparison from '../TextComparison'

const long = (text: string) => text.length > 300 || text.split('\n', 7).length > 6

export default function FieldComparison({
  before,
  after,
  undo,
}: {
  before: string
  after: string
  undo?: boolean
}) {
  const left = undo ? 'Current' : 'Before'
  const right = undo ? 'After undo' : 'After'
  if (long(before) || long(after)) {
    return (
      <dd className="linked-long-change">
        <TextComparison before={before} after={after} left={left} right={right} />
      </dd>
    )
  }
  return (
    <dd>
      <div>
        <small>{left}</small>
        <span dir="auto">{before || <em>Empty</em>}</span>
      </div>
      <div>
        <small>{right}</small>
        <span dir="auto">{after || <em>Empty</em>}</span>
      </div>
    </dd>
  )
}
