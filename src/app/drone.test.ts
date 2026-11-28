import { describe, expect, it } from 'vitest'
import { droneMidis, exploreRoot, parseDroneLevel, subjectRoot } from './drone.ts'

describe('drone', () => {
  it('takes the root from a chord symbol or key', () => {
    expect(subjectRoot('D7')).toBe('D')
    expect(subjectRoot('Bbm7b5')).toBe('Bb')
    expect(subjectRoot('C#')).toBe('C#')
    expect(subjectRoot('H')).toBeNull()
    expect(subjectRoot(undefined)).toBeNull()
  })

  it('follows the last Explore route', () => {
    expect(exploreRoot('#/explore/chords/A7', 'G')).toBe('A')
    expect(exploreRoot('#/explore/keys/F%23', 'G')).toBe('F#')
    expect(exploreRoot('#/explore/scales', 'E')).toBe('E')
    expect(exploreRoot('#/explore', 'E')).toBeNull()
    expect(exploreRoot(undefined, 'E')).toBeNull()
  })

  it('sounds the tonic between D3 and C#4, with the 5th above', () => {
    expect(droneMidis('D', 'tonic')).toEqual([50])
    expect(droneMidis('G', 'fifth')).toEqual([55, 62])
    expect(droneMidis('A', 'tonic')).toEqual([57])
    expect(droneMidis('C', 'tonic')).toEqual([60])
    expect(droneMidis('Db', 'tonic')).toEqual(droneMidis('C#', 'tonic'))
    expect(droneMidis('G', 'off')).toEqual([])
  })

  it('reads a saved level defensively', () => {
    expect(parseDroneLevel(JSON.stringify({ level: 0.3 }))).toBe(0.3)
    expect(parseDroneLevel(JSON.stringify({ level: 4 }))).toBe(1)
    expect(parseDroneLevel('junk')).toBe(0.6)
    expect(parseDroneLevel(null)).toBe(0.6)
  })
})
