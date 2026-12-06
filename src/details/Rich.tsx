import { createContext, useContext, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import { replyPath } from '../files/replyPath'

type FileActions = { root: string; target: string; open: (address: string) => void }
const InsideLink = createContext(false)

function FileButton({
  address,
  children,
  files,
}: {
  address: string
  children: ReactNode
  files: FileActions
}) {
  const title = 'Open in Files · ' + address
  return (
    <button
      type="button"
      key={JSON.stringify([files.target, address])}
      className="rd-reply-path"
      title={title}
      aria-label={title}
      aria-description="Opens the current file in this agent’s checkout. It may have changed since the reply."
      onClick={() => files.open(address)}
    >
      {children}
    </button>
  )
}

// Link only a complete, visible path. Never turn code in a fenced block
// or the contents of a Markdown anchor into a second navigation target.
function renderers(text: string, files?: FileActions): Components {
  return {
    a: ({ href, children }) => {
      if (files && href && typeof children === 'string') {
        const ref = replyPath(href, files.root)
        if (ref && (children === href || children === ref.path || children === ref.path.split('/').at(-1)))
          return (
            <FileButton address={ref.address} files={files}>
              <code>{children}</code>
            </FileButton>
          )
      }
      const link =
        href && /^https?:\/\//i.test(href) ? (
          <a href={href} rel="noreferrer" target="_blank">
            {children}
          </a>
        ) : (
          <code>{children}</code>
        )
      return files ? <InsideLink.Provider value>{link}</InsideLink.Provider> : link
    },
    img: ({ alt }) => <span>{alt || 'Image'}</span>,
    ...(files && {
      code: function Code({ node, children, ...rest }) {
        const linked = useContext(InsideLink)
        const code = <code {...rest}>{children}</code>
        const pos = node?.position
        if (
          linked ||
          !pos ||
          typeof children !== 'string' ||
          text.slice(pos.start.offset, pos.end.offset) !== '`' + children + '`'
        )
          return code
        const ref = replyPath(children, files.root)
        return ref ? (
          <FileButton address={ref.address} files={files}>
            {code}
          </FileButton>
        ) : (
          code
        )
      },
    }),
  }
}

export function Rich({ text, files }: { text: string; files?: FileActions }) {
  return (
    <div className="rd-md">
      <Markdown components={renderers(text, files)}>{text}</Markdown>
    </div>
  )
}
