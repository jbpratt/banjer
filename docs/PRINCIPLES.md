# Banjer — First Principles

A personal theory workbench for 5-string clawhammer banjo. It shows chord shapes,
scales and keys on a real fretboard and plays them, so you can see *why* shapes work:
which string carries the root, 3rd and 5th, and which single note moves to change a chord's
quality. Claude extends it as the learner's theory grows.

## The learner

- 5-string banjo, clawhammer / old-time style; has played some banjo.
- Knows: the three open-G major-triad shapes cycling up the neck (5 1 3 5, 1 3 5 1,
  3 5 1 3), minor as a flattened 3rd, the major-scale step pattern, and diatonic chord
  qualities. Working on 7th chords.

## Product principles

1. **A workbench, not a course.** Explore (chord lab, keys, scales) is the core; Listen
   (slow a recording down, loop it, record over it) and Tune (tuner, note lens, echo) sit
   beside it. No curriculum, queue, or practice log.
2. **Invariants over memorization.** Show every chord as an edit of a shape you already
   know (lower the 3rd → minor; lower a root two frets → ♭7), with the degree on every
   string.
3. **See it, hear it.** Everything on the board can be heard; comparisons play back to
   back.
4. **Linkable.** Every chord and key has a URL (`#/explore/chords/D7`), so Claude can point
   at exactly the thing to look at.
5. **Proven theory.** If the lab says a shape is G7, a test says so too.
6. **A metronome to practice against.** It lives in the app shell, not a view, so the click
   keeps going while you move around Explore.

## Music-model principles

- **Pitch is a MIDI number.** Spelling (C♯ vs D♭) is derived from context and is never
  the identity of a note. Spell by letter: a chord tone from its root and degree (Gm7 has
  B♭, Bdim7 has A♭), a scale note from its step (F♯ major has E♯). Routes keep the
  spelling they were written with (`#/explore/keys/C%23` stays C♯).
- **Positions are (string, fret).** Strings are numbered 1 (high D in open G) to 5
  (short drone string), matching banjo tab. The 5th string begins at the 5th fret: its
  fret is either 0 (open) or an absolute neck fret ≥ 6, as written in tab.
- **Tuning and capo are data.** Nothing assumes open G. Fret numbers on strings 1–4 are
  relative to the capo, as in tab. The 5th string's spike and retune are data too, and
  different: a spike (`Setup.fifthRaise`) moves its nut up and leaves fretted notes alone; a
  retune (`Setup.fifthTune`) shifts every 5th-string pitch and leaves the nut at 5. A capo at
  6 or higher clamps the 5th string as well.
- **The theory core is pure and proven.** No React or DOM in `src/theory`. If the
  fretboard says it's a G chord, a test says so too.

## Design principles

- **The fretboard is the hero.** Draw it physically plausible: equal-tempered fret
  spacing, the 5th-string peg at fret 5, and banjo inlays at 3, 5, 7, 10, 12, 15, 17,
  19, 22.
- **Never encode with color alone.** Use shape + color + label (colorblind-safe).
- **Calm, warm, crafted.** One accent color. Little motion.
- **Light and dark are both first-class.** Respect `prefers-reduced-motion`.
- **Accessible by construction.** Semantic HTML, visible focus, labelled controls.

## Architecture principles

- **Stack:** React + TypeScript + Vite, CSS Modules + CSS custom-property tokens,
  Vitest. pdf.js (`pdfjs-dist`, loaded lazily) reads tab PDFs. No other runtime dependency
  without asking.
- **Layers** (imports point downward only):

  | Layer | Path | Rule |
  | --- | --- | --- |
  | Domain | `src/domain` | Types only. The contract everyone builds against. |
  | Theory | `src/theory` | Pure music logic. Fully unit-tested. |
  | Audio | `src/audio` | Web Audio banjo synth, metronome, drone, looper (`ear/`) and mic analysis (`listen/`). No React. |
  | Import | `src/import` | Reads tab PDFs into a `Tab`: pdf.js glyphs and paths → pure recognizer. No React. |
  | Instrument views | `src/ui/instrument` | Fretboard, chord diagram. Props in, no global state. |
  | App | `src/app` | Shell, Explore, Listen and Tune views, settings, the shared mic (`mic.ts`). |
  | Content | `content/` | The chord-shape library. Authored by Claude. |

- **Schedule sound on the audio clock.** Notes start at `AudioContext` times (use
  `audition`'s `delayMs`, or a lookahead scheduler that books ahead on that clock, as the
  metronome and tab player do), never via `setTimeout`.
- **Static-build friendly.** No backend; settings (including Explore's tuning) live in
  `localStorage`.

## Listening and recording (added 2026-11-28 by request)

- **The mic checks, it doesn't grade.** Tuning, "which notes sounded", and timing are shown as
  facts against what the app expects (the tuning, the chord on screen, the click). No scores,
  streaks, or history; drill results last for the session only.
- **Takes and loops are scratch.** A recording or a loop belongs to the thing it was made for,
  with no dates or stats, so it never becomes a practice log. Takes recorded with nothing
  loaded (Listen's "Just record") sit on Listen's empty page. Export a take to keep it.
- **Hand-rolled DSP.** Pitch, onsets, time-stretch and resampling are pure, Node-tested code in
  `src/audio`. No GPL/LGPL audio libraries and no ML runtime.

## Tabs (added 2026-11-28 by request)

- **Read tabs, don't host them.** The learner imports tab PDFs they have; Banjer reads them
  into a playable tab (`src/import`), stored only in this browser. No built-in tune library.
- **Say what was guessed.** The reader reports what it couldn't read or inferred (an unprinted
  time signature, a doubtful rhythm) in plain words, and the original page is one click away.
- **Per-tab settings, no history.** Speed, transpose and loop are remembered per tab; no dates,
  play counts or progress.
- **Other people's tabs stay out of the repo.** Real PDFs used for testing live in the
  gitignored `fixtures/local/`; committed tests use original sample tabs.

## Non-goals for v1

- Grading, scores, or timing history from the mic
- Lessons, practice queues, or progress tracking (removed 2026-11-21 by request)
- Accounts, sync, or any backend
- Standard notation
- Three-finger / bluegrass content (the model supports it; the content doesn't)
- In-app Claude chat (the schema is ready for it)
