// Test-only: the parts of a Tab a read must reproduce (no source boxes, positions or warnings).
import type { Tab } from '../../domain/types.ts'

export function musical(tab: Tab) {
  return {
    title: tab.title,
    subtitle: tab.subtitle,
    author: tab.author,
    setup: tab.setup,
    tuningText: tab.tuningText,
    // The mode is only read when it's printed; SAMPLE_TAB's subtitle prints just the tonic.
    key: tab.key ? { tonic: tab.key.tonic, text: tab.key.text } : undefined,
    timeSignature: tab.timeSignature,
    tempo: tab.tempo,
    measures: tab.measures.map((m) => {
      const { source: _s, events, ...rest } = m
      void _s
      return { ...rest, events: events.map(({ sourceX: _x, ...e }) => (void _x, e)) }
    }),
  }
}
