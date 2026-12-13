import './message-project.css'

// Keep the part that distinguishes two checkouts visible when the name truncates.
export function ProjectName({ name, tag }: { name: string; tag: string }) {
  return (
    <span className="message-project" title={name}>
      <bdi>{name}</bdi>
      <bdi> · {tag}</bdi>
    </span>
  )
}
