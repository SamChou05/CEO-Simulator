import { FileCode2 } from 'lucide-react'
import { receiptPaths } from '../files/receiptPath'
import type { Message } from '../types'
import { Block } from './Panel'
import { usePanel } from './context'
import './receipt-files.css'

export function ReceiptFiles({ message }: { message: Message }) {
  const { p, snapshot, open } = usePanel()
  const found = snapshot?.projects.filter((v) => v.id === p.id).length === 1 && receiptPaths(p, message.id)
  if (!found) return <Block label="Relevant files" text={message.files!} />
  const { receipt, parts, checkout, sender, name } = found
  return (
    <div className="rd-stack rd-tight">
      <div className="rd-name">Relevant files</div>
      <div className="rd-copy receipt-files">
        {parts.map(({ text, ref }, index) => {
          if (!ref) return text
          const label = 'Open in Files · ' + name + ' · ' + ref.address
          const address = text.trim()
          const offset = text.indexOf(address)
          return (
            <span key={index}>
              {text.slice(0, offset)}
              <button
                type="button"
                aria-label={label}
                title={label}
                key={JSON.stringify([checkout.target, receipt])}
                onClick={() =>
                  open({
                    kind: 'files',
                    worker: sender,
                    file: ref.path,
                    replyPath: { target: checkout.target, address: ref.address, receipt },
                  })
                }
              >
                <FileCode2 size={13} aria-hidden />
                <bdi dir="ltr">{address}</bdi>
              </button>
              {text.slice(offset + address.length)}
            </span>
          )
        })}
      </div>
      <span className="rd-muted">
        Opens the current checkout for <bdi>{name}</bdi> · <bdi>{checkout.branch}</bdi>. Files may have
        changed.
      </span>
    </div>
  )
}
