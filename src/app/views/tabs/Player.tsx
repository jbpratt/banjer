import type { PlayerProps } from './tabTypes.ts'

/** The player screen. Placeholder until the player lane lands. */
export function Player({ meta }: PlayerProps) {
  return <p>{meta.title}</p>
}
