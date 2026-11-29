# Banjer

A clawhammer banjo theory workbench: chord lab, keys, and scales on a real fretboard.
Read `docs/PRINCIPLES.md` before changing anything; it defines the conventions below.

## Commands

- `pnpm dev`: app at http://localhost:5173, with content hot reload
- `pnpm test`: Vitest (theory, voicings, audio, shape validation)
- `pnpm typecheck`: `tsc` (strict, `noUncheckedIndexedAccess`)
- `pnpm build`: typecheck + production build

## Deploy

GitHub Pages at https://jbpratt.github.io/banjer/ via `.github/workflows/pages.yml`: pushes to `main`
and PRs run install, typecheck, test, and build; a push to `main` then deploys `dist/`.
`base: './'` keeps asset and worker URLs relative, so it works under any subpath. Node comes from
`.nvmrc`; pnpm comes from `packageManager` in `package.json`.

## Layout

| Path | What |
| --- | --- |
| `src/domain/types.ts` | The contract: positions, tunings, setups, chord shapes |
| `src/theory/` | Pure music logic (pitch, neck, scales, chords, voicings, keys, validation) |
| `src/audio/` | Web Audio banjo synth, metronome, drone (`AudioEngine` in `types.ts`) |
| `src/audio/ear/` | Listen's slow-down looper: stretch, resample, render worker, recording matcher |
| `src/audio/listen/` | Mic capture and pure DSP: pitch, onsets, chord check, latency |
| `src/audio/tab/` | Tab player: pure lookahead planner (`plan.ts`) and Web Audio wiring (`player.ts`) |
| `src/ui/instrument/` | Fretboard, ChordDiagram, dev Gallery at `#gallery` (props in `types.ts`) |
| `src/ui/controls/` | Explore controls: Toolbar, RootPicker, ChoiceChips/ChipSet, Segmented |
| `src/app/` | Shell, Explore (`views/explore/`), metronome dock (`views/Metronome.tsx`), settings |
| `src/app/views/listen/` | Listen: load a recording, loop, slow down, record takes, match key and tuning |
| `src/app/views/tune/` | Tune: tuner, note lens, echo (call and response) |
| `src/app/views/tabs/` | Tabs: library, import queue, IndexedDB store (`tabStore.ts`), player, Original strip |
| `src/import/` | Tab PDF reader (`readTabPdf`): pdf.js, lazy-loaded, never on the initial bundle |
| `src/app/mic.ts` | The one mic owner: ref-counted leases (`acquireMic`, `useMic`), error help, latency |
| `src/styles/` | Design tokens and global CSS (spec in `docs/research/design.md`) |
| `content/shapes.ts` | Chord-shape library; Claude authors it |
| `docs/research/` | Clawhammer and design research the content and UI are built from |

Imports point downward only: domain ← theory ← audio / ui ← app. `content/` imports
only `src/domain` types.

## Links

Explore is the core, with Listen, Tune and Tabs beside it (and the metronome dock everywhere).
Point the learner at exact views in chat:

- `#/explore/chords/D7`: chord lab (major shapes up the neck, one-note moves to any quality)
- `#/explore/keys/G`, `#/explore/keys/A/dorian`: scale steps, I–vii°, diatonic 7ths; a mode
  after the key (`mixolydian`, `dorian`, `aeolian`)
- `#/explore/scales`: scales and tones, with harmonics
- `?t=<tuning>&capo=<n>` on any Explore link adopts that setup (`#/explore/keys/D?t=double-c&capo=2`)
- `#/listen?src=<audio url>&a=12.5&b=20&speed=0.7&semi=-2`: a recording, looped and slowed
- `#/tune`, `#/tune/notes`, `#/tune/echo`: tuner, note lens, echo
- `#/tabs`: the tab library; `#/tabs?src=<pdf url>` imports a PDF from a link, then opens it
- `#/tabs/<id-or-slug>?speed=0.7&semi=2&loop=B&at=5`: a tab (`greasy-coat` works if the slug is
  unique), at 70%, up 2, looping part B, from measure 5. `loop` is a part letter, `all`, or
  printed measures `9-18`; speed 0.25–1.5, semi −12…12

Theory lives in `src/theory/voicings.ts`.

## Authoring conventions

- Strings are numbered 1 (high D) to 5 (short drone). Frets on strings 1–4 are relative to
  the capo; on string 5, 0 = open, otherwise the absolute neck fret (≥ 6).
- Note names are spelled by letter in context (`spellInChord`, `spellInScale`, `chordNotes`)
  and shown through `prettyNote` ("B♭m7♭5"); never respell a route's root to a plain name.
- Every shape in `content/shapes.ts` must pass `validateShape` (`content/content.test.ts`):
  strings 1–4 sound only chord tones, and all tones are present (5th optional).
- New chord qualities go in `CHORD_QUALITIES` and `CHORD_FORMULAS` (`src/theory/chords.ts`),
  plus a rule in `QUALITY_RULES` and a substitution path in `voicings.ts` if the lab should
  derive them.
