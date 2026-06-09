import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  addPitchBendsToNoteEvents,
  BasicPitch,
  noteFramesToTime,
  outputToNotesPoly,
} from '@spotify/basic-pitch'
import decode from 'audio-decode'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const inputPath = path.join(root, 'public', 'test-track.mp3')
const modelUrl = 'http://127.0.0.1:5173/basic-pitch-model/model.json'
const outputDir = path.join(root, 'output')

const strings = [
  { name: 'e', midi: 64 },
  { name: 'B', midi: 59 },
  { name: 'G', midi: 55 },
  { name: 'D', midi: 50 },
  { name: 'A', midi: 45 },
  { name: 'E', midi: 40 },
]

const noteNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const modeKey = 'playable'
const transcriptionModes = {
  melody: {
    label: '主旋律优先',
    gridSubdivisions: 2,
    minConfidence: 0.48,
    minDurationInGrid: 0.55,
    maxNotesPerSlot: 1,
    noteFrameThreshold: 0.42,
    onsetThreshold: 0.36,
    minNoteLength: 7,
    densityWarning: 3.8,
    maxFretJump: 8,
    maxMidiJump: 12,
    isolatedConfidence: 0.55,
    minMidi: 52,
    maxMidi: 76,
  },
  playable: {
    label: '可演奏编配',
    gridSubdivisions: 2,
    minConfidence: 0.34,
    minDurationInGrid: 0.45,
    maxNotesPerSlot: 1,
    noteFrameThreshold: 0.36,
    onsetThreshold: 0.32,
    minNoteLength: 6,
    densityWarning: 5,
    maxFretJump: 10,
    maxMidiJump: 14,
    isolatedConfidence: 0.44,
    minMidi: 45,
    maxMidi: 78,
  },
  full: {
    label: '尽量完整',
    gridSubdivisions: 4,
    minConfidence: 0.22,
    minDurationInGrid: 0.35,
    maxNotesPerSlot: 2,
    noteFrameThreshold: 0.32,
    onsetThreshold: 0.28,
    minNoteLength: 5,
    densityWarning: 7,
    maxFretJump: 14,
    maxMidiJump: 19,
    isolatedConfidence: 0.28,
    minMidi: 40,
    maxMidi: 83,
  },
}

function midiToName(midi) {
  return `${noteNames[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`
}

function mixToMono(channelData) {
  const length = channelData[0]?.length ?? 0
  const mixed = new Float32Array(length)
  for (const channel of channelData) {
    for (let i = 0; i < length; i += 1) mixed[i] += channel[i] / channelData.length
  }
  return mixed
}

function resampleLinear(samples, sourceRate, targetRate) {
  if (sourceRate === targetRate) return samples
  const ratio = sourceRate / targetRate
  const length = Math.max(1, Math.floor(samples.length / ratio))
  const output = new Float32Array(length)
  for (let i = 0; i < length; i += 1) {
    const position = i * ratio
    const leftIndex = Math.floor(position)
    const rightIndex = Math.min(samples.length - 1, leftIndex + 1)
    const fraction = position - leftIndex
    output[i] = samples[leftIndex] * (1 - fraction) + samples[rightIndex] * fraction
  }
  return output
}

function rms(samples) {
  let sum = 0
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}

function estimateTempo(samples, sampleRate) {
  const frameSize = 1024
  const hopSize = 512
  const energies = []
  for (let offset = 0; offset + frameSize < samples.length; offset += hopSize) {
    energies.push(rms(samples.subarray(offset, offset + frameSize)))
  }

  const peaks = []
  const hopSeconds = hopSize / sampleRate
  for (let i = 1; i < energies.length - 1; i += 1) {
    const local = (energies[i - 1] + energies[i] + energies[i + 1]) / 3
    if (energies[i] > local * 1.25 && energies[i] > 0.018) peaks.push(i * hopSeconds)
  }

  const intervals = []
  for (let i = 1; i < peaks.length; i += 1) {
    const interval = peaks[i] - peaks[i - 1]
    if (interval >= 0.25 && interval <= 1.2) intervals.push(interval)
  }
  if (!intervals.length) return 96
  intervals.sort((a, b) => a - b)
  return normalizeTempo(Math.round(60 / intervals[Math.floor(intervals.length / 2)]))
}

function normalizeTempo(tempo) {
  let normalized = tempo
  while (normalized > 180) normalized = Math.round(normalized / 2)
  while (normalized < 60) normalized = Math.round(normalized * 2)
  return normalized
}

function choosePosition(midi, previous, blockedStrings = new Set()) {
  const candidates = strings
    .map((string, stringIndex) => ({ stringIndex, fret: midi - string.midi }))
    .filter(
      (candidate) =>
        candidate.fret >= 0 && candidate.fret <= 19 && !blockedStrings.has(candidate.stringIndex),
    )

  if (!candidates.length) return null
  return candidates
    .map((candidate) => ({
      ...candidate,
      cost: previous
        ? Math.abs(candidate.fret - previous.fret) * 2.2 +
          Math.abs(candidate.stringIndex - previous.stringIndex) * 1.1 +
          Math.abs(candidate.fret - 5) * 0.25 +
          (candidate.fret > 12 ? 8 : 0)
        : Math.abs(candidate.fret - 5) + (candidate.fret > 12 ? 8 : 0),
    }))
    .sort((a, b) => a.cost - b.cost)[0]
}

function assignPositions(events, tempo, mode) {
  const grid = 60 / Math.max(50, tempo) / mode.gridSubdivisions
  const notes = []
  let previous = null
  const arrangedEvents = arrangePlayableEvents(events, grid, mode)
  for (const event of arrangedEvents.sort((a, b) => a.time - b.time || a.midi - b.midi)) {
    if (event.midi < mode.minMidi || event.midi > mode.maxMidi) continue
    const time = Math.max(0, Math.round(event.time / grid) * grid)
    const blocked = new Set(
      notes.filter((note) => Math.abs(note.time - time) <= grid * 0.75).map((note) => note.string),
    )
    const position = choosePosition(event.midi, previous, blocked)
    if (!position) continue
    previous = position
    notes.push({
      time,
      duration: Math.max(grid, Math.round(event.duration / grid) * grid),
      midi: event.midi,
      note: midiToName(event.midi),
      string: position.stringIndex,
      stringName: strings[position.stringIndex].name,
      fret: position.fret,
      confidence: event.confidence,
    })
  }
  return notes
}

function arrangePlayableEvents(events, grid, mode) {
  const buckets = new Map()
  for (const event of events) {
    if (!Number.isFinite(event.midi) || event.duration < grid * mode.minDurationInGrid) continue
    const slot = Math.round(event.time / grid)
    if (!buckets.has(slot)) buckets.set(slot, [])
    buckets.get(slot).push(event)
  }

  return [...buckets.entries()].flatMap(([slot, bucket]) => {
    const strongest = bucket
      .filter((event) => event.confidence >= mode.minConfidence)
      .sort(
        (a, b) =>
          b.confidence - a.confidence ||
          b.duration - a.duration ||
          Math.abs(b.midi - 64) - Math.abs(a.midi - 64),
      )
    const selected = strongest.slice(0, mode.maxNotesPerSlot)
    return selected.map((event) => ({
      ...event,
      time: slot * grid,
      duration: Math.max(grid, Math.round(event.duration / grid) * grid),
    }))
  })
}

function postProcessPlayableNotes(notes, tempo, mode) {
  const grid = 60 / Math.max(50, tempo) / mode.gridSubdivisions
  const merged = []

  for (const note of notes) {
    const previous = merged.at(-1)
    if (
      previous &&
      previous.midi === note.midi &&
      previous.string === note.string &&
      previous.fret === note.fret &&
      note.time - (previous.time + previous.duration) <= grid * 0.75
    ) {
      previous.duration = Math.max(previous.duration, note.time + note.duration - previous.time)
      previous.confidence = Math.max(previous.confidence ?? 0, note.confidence ?? 0)
      continue
    }
    merged.push({ ...note })
  }

  const cleaned = []
  for (let index = 0; index < merged.length; index += 1) {
    const note = merged[index]
    const previous = cleaned.at(-1)
    const next = merged[index + 1]
    const confidence = note.confidence ?? 0
    const previousGap = previous ? note.time - (previous.time + previous.duration) : Infinity
    const nextGap = next ? next.time - (note.time + note.duration) : Infinity
    const isolated = previousGap > grid * 1.75 && nextGap > grid * 1.75
    const bigPitchJump =
      previous &&
      Math.abs(note.midi - previous.midi) > mode.maxMidiJump &&
      Math.abs(note.fret - previous.fret) > mode.maxFretJump

    if (isolated && confidence < mode.isolatedConfidence) continue
    if (bigPitchJump && confidence < mode.isolatedConfidence) continue
    cleaned.push(note)
  }

  return cleaned
}

function buildTabText(notes, duration) {
  const slots = Math.max(24, Math.ceil(duration * 3))
  return strings
    .map((string, stringIndex) => {
      const cells = Array.from({ length: slots }, () => '--')
      notes
        .filter((note) => note.string === stringIndex)
        .forEach((note) => {
          const slot = Math.min(slots - 1, Math.round((note.time / duration) * (slots - 1)))
          cells[slot] = String(note.fret).padStart(2, '-')
        })
      return `${string.name}|${cells.join('')}`
    })
    .join('\n')
}

async function main() {
  const mode = transcriptionModes[modeKey]
  const bytes = await fs.readFile(inputPath)
  const decoded = await decode(bytes)
  const mono = mixToMono(decoded.channelData)
  const modelInput = resampleLinear(mono, decoded.sampleRate, 22050)
  const duration = modelInput.length / 22050
  const tempo = estimateTempo(modelInput, 22050)
  const basicPitch = new BasicPitch(modelUrl)
  const frames = []
  const onsets = []
  const contours = []

  await basicPitch.evaluateModel(
    modelInput,
    (frameOutput, onsetOutput, contourOutput) => {
      frames.push(...frameOutput)
      onsets.push(...onsetOutput)
      contours.push(...contourOutput)
    },
    (progress) => {
      process.stdout.write(`\rBasic Pitch: ${Math.round(progress * 100)}%`)
    },
  )
  process.stdout.write('\n')

  const noteEvents = noteFramesToTime(
    addPitchBendsToNoteEvents(
      contours,
      outputToNotesPoly(frames, onsets, mode.noteFrameThreshold, mode.onsetThreshold, mode.minNoteLength),
    ),
  )
  const events = noteEvents.map((event) => ({
    time: event.startTimeSeconds,
    duration: event.durationSeconds,
    midi: Math.round(event.pitchMidi),
    confidence: Math.max(0.1, Math.min(1, event.amplitude ?? 0.7)),
  }))
  const notes = postProcessPlayableNotes(assignPositions(events, tempo, mode), tempo, mode)
  const confidence = notes.length
    ? notes.reduce((sum, note) => sum + note.confidence, 0) / notes.length
    : 0

  const result = {
    input: inputPath,
    engine: 'Basic Pitch ML',
    mode: mode.label,
    duration,
    tempo,
    sourceEvents: events.length,
    playableNotes: notes.length,
    confidence,
    warnings: [
      ...(notes.length / duration > mode.densityWarning
        ? ['音符密度很高，可能包含完整混音中的伴奏、鼓点或泛音。']
        : []),
      ...(confidence < 0.42 ? ['模型置信度偏低，生成谱需要人工复核。'] : []),
    ],
    notes,
  }

  await fs.mkdir(outputDir, { recursive: true })
  await fs.writeFile(path.join(outputDir, 'fixture-transcription.json'), JSON.stringify(result, null, 2))
  await fs.writeFile(path.join(outputDir, 'fixture-tab.txt'), buildTabText(notes, duration))

  console.log(`engine: ${result.engine}`)
  console.log(`mode: ${result.mode}`)
  console.log(`duration: ${duration.toFixed(2)}s`)
  console.log(`tempo: ${tempo} BPM`)
  console.log(`source events: ${events.length}`)
  console.log(`playable notes: ${notes.length}`)
  console.log(`confidence: ${Math.round(confidence * 100)}%`)
  if (result.warnings.length) console.log(`warnings: ${result.warnings.join(' ')}`)
  console.log('wrote output/fixture-transcription.json')
  console.log('wrote output/fixture-tab.txt')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
