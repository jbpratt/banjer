import type { TabStaffProps } from './types.ts'

/** The tab, drawn as wrapping SVG staves. Placeholder until the staff lane lands. */
export function TabStaff({ measures, label, className }: TabStaffProps) {
  return (
    <figure className={className} aria-label={label}>
      <p>{measures.length} measures</p>
    </figure>
  )
}
