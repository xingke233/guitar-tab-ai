import { useEffect, useMemo, useRef, useState } from 'react'
import {
  addPitchBendsToNoteEvents,
  BasicPitch,
  noteFramesToTime,
  outputToNotesPoly,
} from '@spotify/basic-pitch'
import './App.css'

const STRINGS = [
  { name: 'e', midi: 64 },
  { name: 'B', midi: 59 },
  { name: 'G', midi: 55 },
  { name: 'D', midi: 50 },
  { name: 'A', midi: 45 },
  { name: 'E', midi: 40 },
]

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const BASIC_PITCH_MODEL_URL = '/basic-pitch-model/model.json'
const TRANSCRIPTION_MODES = {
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
const DEMO_NOTES = [
  { time: 0, duration: 0.5, midi: 52 },
  { time: 0.5, duration: 0.5, midi: 55 },
  { time: 1, duration: 0.5, midi: 59 },
  { time: 1.5, duration: 0.5, midi: 64 },
  { time: 2, duration: 0.5, midi: 67 },
  { time: 2.5, duration: 0.5, midi: 64 },
  { time: 3, duration: 0.5, midi: 59 },
  { time: 3.5, duration: 0.75, midi: 55 },
]

function midiToFrequency(midi) {
  return 440 * 2 ** ((midi - 69) / 12)
}

function frequencyToMidi(frequency) {
  return Math.round(69 + 12 * Math.log2(frequency / 440))
}

function midiToName(midi) {
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function sortAndReindexNotes(notes) {
  return [...notes]
    .sort((a, b) => a.time - b.time || a.stringIndex - b.stringIndex || a.fret - b.fret)
    .map((note, index) => ({
      ...note,
      id: note.id ?? `note-${index}-${Math.round(note.time * 1000)}-${note.midi}`,
    }))
}

function calculateRms(samples) {
  let sum = 0
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}

function median(values) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

function downsample(buffer, sourceRate, targetRate = 11025) {
  if (sourceRate <= targetRate) return { samples: buffer, sampleRate: sourceRate }
  const ratio = sourceRate / targetRate
  const length = Math.floor(buffer.length / ratio)
  const samples = new Float32Array(length)
  for (let i = 0; i < length; i += 1) {
    const start = Math.floor(i * ratio)
    const end = Math.min(buffer.length, Math.floor((i + 1) * ratio))
    let sum = 0
    for (let j = start; j < end; j += 1) sum += buffer[j]
    samples[i] = sum / Math.max(1, end - start)
  }
  return { samples, sampleRate: targetRate }
}

function mixToMono(audioBuffer) {
  const mixed = new Float32Array(audioBuffer.length)
  for (let channelIndex = 0; channelIndex < audioBuffer.numberOfChannels; channelIndex += 1) {
    const channel = audioBuffer.getChannelData(channelIndex)
    for (let i = 0; i < channel.length; i += 1) mixed[i] += channel[i] / audioBuffer.numberOfChannels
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

function estimatePitchYin(samples, sampleRate) {
  const rms = calculateRms(samples)
  if (rms < 0.018) return null

  const minTau = Math.floor(sampleRate / 880)
  const maxTau = Math.floor(sampleRate / 73)
  const difference = new Float32Array(maxTau + 1)
  const cumulative = new Float32Array(maxTau + 1)

  for (let tau = minTau; tau <= maxTau; tau += 1) {
    let sum = 0
    for (let i = 0; i < samples.length - tau; i += 1) {
      const delta = samples[i] - samples[i + tau]
      sum += delta * delta
    }
    difference[tau] = sum
  }

  let running = 0
  let bestTau = -1
  let bestScore = 1
  for (let tau = minTau; tau <= maxTau; tau += 1) {
    running += difference[tau]
    cumulative[tau] = difference[tau] * tau / Math.max(running, 1e-9)
    if (cumulative[tau] < 0.14 && cumulative[tau] < bestScore) {
      bestTau = tau
      bestScore = cumulative[tau]
      while (tau + 1 <= maxTau && cumulative[tau + 1] < cumulative[tau]) tau += 1
      bestTau = tau
      bestScore = cumulative[tau]
      break
    }
    if (cumulative[tau] < bestScore) {
      bestTau = tau
      bestScore = cumulative[tau]
    }
  }

  if (bestTau < 0 || bestScore > 0.24) return null

  const left = cumulative[bestTau - 1] ?? bestScore
  const center = cumulative[bestTau]
  const right = cumulative[bestTau + 1] ?? bestScore
  const correction = (left - right) / Math.max(2 * (left - 2 * center + right), 1e-9)
  const refinedTau = bestTau + Math.max(-0.5, Math.min(0.5, correction))
  const frequency = sampleRate / refinedTau
  const clarity = Math.max(0, Math.min(1, 1 - bestScore))

  return { frequency, clarity, rms }
}

function choosePlayablePosition(midi, previous, blockedStrings = new Set()) {
  const candidates = STRINGS.map((string, stringIndex) => ({
    stringIndex,
    fret: midi - string.midi,
  })).filter(
    (candidate) =>
      candidate.fret >= 0 && candidate.fret <= 19 && !blockedStrings.has(candidate.stringIndex),
  )

  if (candidates.length === 0) return null
  if (!previous) {
    return candidates
      .map((candidate) => ({
        ...candidate,
        cost: Math.abs(candidate.fret - 5) + (candidate.fret > 12 ? 8 : 0),
      }))
      .sort((a, b) => a.cost - b.cost)[0]
  }

  return candidates
    .map((candidate) => ({
      ...candidate,
      cost:
        Math.abs(candidate.fret - previous.fret) * 2.2 +
        Math.abs(candidate.stringIndex - previous.stringIndex) * 1.1 +
        Math.abs(candidate.fret - 5) * 0.25 +
        (candidate.fret > 12 ? 8 : 0),
    }))
    .sort((a, b) => a.cost - b.cost)[0]
}

function segmentPitchTrack(frames, hopSeconds) {
  const segments = []
  let active = null

  for (const frame of frames) {
    if (!frame.midi) {
      if (active) {
        active.end = frame.time
        segments.push(active)
        active = null
      }
      continue
    }

    const shouldStart =
      !active ||
      Math.abs(frame.midiFloat - median(active.midiFloats)) > 0.65 ||
      frame.time - active.lastTime > hopSeconds * 2.5

    if (shouldStart) {
      if (active) {
        active.end = frame.time
        segments.push(active)
      }
      active = {
        start: frame.time,
        end: frame.time + hopSeconds,
        lastTime: frame.time,
        midiFloats: [frame.midiFloat],
        clarities: [frame.clarity],
        rms: [frame.rms],
      }
    } else {
      active.end = frame.time + hopSeconds
      active.lastTime = frame.time
      active.midiFloats.push(frame.midiFloat)
      active.clarities.push(frame.clarity)
      active.rms.push(frame.rms)
    }
  }

  if (active) segments.push(active)
  return segments
}

function quantizeNotes(segments, tempo, previousPosition) {
  const grid = 60 / Math.max(50, tempo) / 4
  let lastPosition = previousPosition

  return segments
    .map((segment) => {
      const duration = Math.max(grid, Math.round((segment.end - segment.start) / grid) * grid)
      const time = Math.max(0, Math.round(segment.start / grid) * grid)
      const midi = Math.round(median(segment.midiFloats))
      const position = choosePlayablePosition(midi, lastPosition)
      if (!position) return null
      lastPosition = position
      return {
        time,
        duration,
        midi,
        note: midiToName(midi),
        confidence: median(segment.clarities),
        ...position,
      }
    })
    .filter(Boolean)
    .filter((note) => note.duration >= grid * 0.75)
}

function assignPlayablePositions(events, tempo, modeKey = 'playable') {
  const mode = TRANSCRIPTION_MODES[modeKey] ?? TRANSCRIPTION_MODES.playable
  const grid = 60 / Math.max(50, tempo) / mode.gridSubdivisions
  const arrangedEvents = arrangePlayableEvents(events, grid, mode)
  const sorted = arrangedEvents
    .filter((event) => event.midi >= mode.minMidi && event.midi <= mode.maxMidi)
    .sort((a, b) => a.time - b.time || a.midi - b.midi)
  const notes = []
  let previousPosition = null

  for (let i = 0; i < sorted.length; i += 1) {
    const event = sorted[i]
    const chordTime = Math.round(event.time / grid) * grid
    const blockedStrings = new Set(
      notes
        .filter((note) => Math.abs(note.time - chordTime) <= grid * 0.75)
        .map((note) => note.stringIndex),
    )
    const position = choosePlayablePosition(event.midi, previousPosition, blockedStrings)
    if (!position) continue

    previousPosition = position
    notes.push({
      ...event,
      time: Math.max(0, chordTime),
      duration: Math.max(grid, Math.round(event.duration / grid) * grid),
      note: midiToName(event.midi),
      ...position,
    })
  }

  return notes.map((note, index) => ({
    ...note,
    id: `note-${index}`,
  }))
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

function postProcessPlayableNotes(notes, tempo, modeKey) {
  const mode = TRANSCRIPTION_MODES[modeKey] ?? TRANSCRIPTION_MODES.playable
  const grid = 60 / Math.max(50, tempo) / mode.gridSubdivisions
  const merged = []

  for (const note of notes) {
    const previous = merged.at(-1)
    if (
      previous &&
      previous.midi === note.midi &&
      previous.stringIndex === note.stringIndex &&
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

  return sortAndReindexNotes(cleaned)
}

function buildDiagnostics(notes, duration, engine, modeKey, sourceEvents = 0, extraWarnings = []) {
  const mode = TRANSCRIPTION_MODES[modeKey] ?? TRANSCRIPTION_MODES.playable
  const averageConfidence = notes.length
    ? notes.reduce((sum, note) => sum + (note.confidence ?? 0.75), 0) / notes.length
    : 0
  const noteDensity = duration ? notes.length / duration : 0
  const usedStrings = new Set(notes.map((note) => note.stringIndex)).size
  const warnings = [...extraWarnings]

  if (!notes.length) warnings.push('没有生成可演奏音符。')
  if (averageConfidence < 0.42) warnings.push('模型置信度偏低，生成谱需要人工复核。')
  if (noteDensity > mode.densityWarning) warnings.push('音符密度很高，可能包含完整混音中的伴奏、鼓点或泛音。')
  if (usedStrings < 2 && notes.length > 8) warnings.push('谱面集中在少数字符串上，可能不是自然吉他把位。')

  return {
    engine,
    mode: mode.label,
    modeKey,
    sourceEvents,
    confidence: averageConfidence,
    playableCoverage: Math.min(1, notes.reduce((sum, note) => sum + note.duration, 0) / duration),
    pitchFrames: notes.length,
    totalFrames: Math.max(notes.length, Math.round(duration * 10)),
    noteDensity,
    warnings,
  }
}

async function analyzeWithBasicPitch(audioBuffer, modeKey, onProgress) {
  const mode = TRANSCRIPTION_MODES[modeKey] ?? TRANSCRIPTION_MODES.playable
  const basicPitch = new BasicPitch(BASIC_PITCH_MODEL_URL)
  const frames = []
  const onsets = []
  const contours = []
  const mono = mixToMono(audioBuffer)
  const modelInput = resampleLinear(mono, audioBuffer.sampleRate, 22050)
  const tempo = estimateTempoFromSamples(modelInput, 22050)

  await basicPitch.evaluateModel(
    modelInput,
    (frameOutput, onsetOutput, contourOutput) => {
      frames.push(...frameOutput)
      onsets.push(...onsetOutput)
      contours.push(...contourOutput)
    },
    (progress) => {
      onProgress(Math.max(2, Math.min(96, Math.round(progress * 100))))
    },
  )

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
    pitchBends: event.pitchBends,
  }))

  const notes = postProcessPlayableNotes(assignPlayablePositions(events, tempo, modeKey), tempo, modeKey)
  return {
    tempo,
    notes,
    diagnostics: buildDiagnostics(notes, audioBuffer.duration, 'Basic Pitch ML', modeKey, events.length),
  }
}

function estimateTempo(energies, hopSeconds) {
  const peaks = []
  for (let i = 1; i < energies.length - 1; i += 1) {
    const local = (energies[i - 1] + energies[i] + energies[i + 1]) / 3
    if (energies[i] > local * 1.25 && energies[i] > 0.018) peaks.push(i * hopSeconds)
  }
  if (peaks.length < 4) return 96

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

function estimateTempoFromSamples(samples, sampleRate) {
  const frameSize = 1024
  const hopSize = 512
  const energies = []

  for (let offset = 0; offset + frameSize < samples.length; offset += hopSize) {
    energies.push(calculateRms(samples.subarray(offset, offset + frameSize)))
  }

  return estimateTempo(energies, hopSize / sampleRate)
}

async function analyzeWithYin(file, audioBuffer, onProgress = () => {}) {
  const mono = mixToMono(audioBuffer)
  const { samples, sampleRate } = downsample(mono, audioBuffer.sampleRate)
  const frameSize = 2048
  const hopSize = 512
  const pitchFrames = []
  const energies = []

  for (let offset = 0; offset + frameSize < samples.length; offset += hopSize) {
    const frame = samples.subarray(offset, offset + frameSize)
    const rms = calculateRms(frame)
    energies.push(rms)

    const pitch = estimatePitchYin(frame, sampleRate)
    if (pitch) {
      const midiFloat = 69 + 12 * Math.log2(pitch.frequency / 440)
      const midi = Math.round(midiFloat)
      const inRange = midi >= 40 && midi <= 83
      pitchFrames.push({
        time: offset / sampleRate,
        midi: inRange ? midi : null,
        midiFloat,
        clarity: pitch.clarity,
        rms: pitch.rms,
      })
    } else {
      pitchFrames.push({
        time: offset / sampleRate,
        midi: null,
        midiFloat: null,
        clarity: 0,
        rms,
      })
    }

    if (pitchFrames.length % 120 === 0) {
      onProgress(Math.round((offset / samples.length) * 100))
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }

  const tempo = estimateTempo(energies, hopSize / sampleRate)
  const segments = segmentPitchTrack(pitchFrames, hopSize / sampleRate)
  const playableNotes = quantizeNotes(segments, tempo).map((note, index) => ({
    ...note,
    id: `note-${index}`,
  }))
  const pitchedFrames = pitchFrames.filter((frame) => frame.midi).length
  const confidence = playableNotes.length
    ? playableNotes.reduce((sum, note) => sum + note.confidence, 0) / playableNotes.length
    : 0
  const playableCoverage = pitchFrames.length ? pitchedFrames / pitchFrames.length : 0

  const warnings = []
  if (playableCoverage < 0.18) warnings.push('可识别旋律覆盖率偏低，可能是完整混音或人声/鼓点干扰。')
  if (confidence < 0.78) warnings.push('音高置信度偏低，建议使用更清晰的单吉他或主旋律音轨。')
  if (playableNotes.length > audioBuffer.duration * 4) {
    warnings.push('音符过密，可能把伴奏泛音或鼓点误识别成旋律。')
  }

  return {
    fileName: file.name,
    duration: audioBuffer.duration,
    tempo,
    notes: playableNotes,
    diagnostics: {
      confidence,
      playableCoverage,
      pitchFrames: pitchedFrames,
      totalFrames: pitchFrames.length,
      warnings,
    },
    sampleRate,
  }
}

async function analyzeAudioFile(file, modeKey, onProgress = () => {}) {
  const audioContext = new AudioContext()
  const arrayBuffer = await file.arrayBuffer()
  const fallbackBufferSource = arrayBuffer.slice(0)
  const audioBuffer = await audioContext.decodeAudioData(arrayBuffer)

  try {
    onProgress(1)
    const mlResult = await analyzeWithBasicPitch(audioBuffer, modeKey, onProgress)
    await audioContext.close()
    return {
      fileName: file.name,
      duration: audioBuffer.duration,
      sampleRate: audioBuffer.sampleRate,
      ...mlResult,
    }
  } catch (error) {
    await audioContext.close()
    const fallbackContext = new AudioContext()
    const fallbackBuffer = await fallbackContext.decodeAudioData(fallbackBufferSource)
    await fallbackContext.close()
    const fallback = await analyzeWithYin(file, fallbackBuffer, onProgress)
    return {
      ...fallback,
      diagnostics: {
        ...fallback.diagnostics,
        engine: 'YIN fallback',
        warnings: [
          `Basic Pitch 加载或推理失败，已降级到 YIN：${error.message}`,
          ...(fallback.diagnostics?.warnings ?? []),
        ],
      },
    }
  }
}

function buildDemoTab() {
  let previous = null
  return {
    fileName: '内置示例旋律',
    duration: 4.5,
    tempo: 112,
    diagnostics: {
      engine: 'Demo',
      confidence: 1,
      playableCoverage: 1,
      modeKey: 'playable',
      pitchFrames: DEMO_NOTES.length,
      totalFrames: DEMO_NOTES.length,
      warnings: [],
    },
    notes: DEMO_NOTES.map((note, index) => {
      const position = choosePlayablePosition(note.midi, previous)
      previous = position
      return {
        ...note,
        ...position,
        id: `demo-${index}`,
        note: midiToName(note.midi),
      }
    }),
  }
}

function TabLines({ notes, currentTime, selectedNoteId, onNoteSelect }) {
  const width = Math.max(920, notes.length * 42)
  const duration = Math.max(1, Math.max(...notes.map((note) => note.time + note.duration), 1))
  const playheadX = 58 + (currentTime / duration) * (width - 110)

  return (
    <div className="tab-scroll" aria-label="吉他谱">
      <svg className="tab-svg" viewBox={`0 0 ${width} 270`} role="img">
        {STRINGS.map((string, index) => {
          const y = 42 + index * 34
          return (
            <g key={string.name}>
              <text x="18" y={y + 5} className="string-label">
                {string.name}
              </text>
              <line x1="54" x2={width - 34} y1={y} y2={y} className="tab-line" />
            </g>
          )
        })}
        {notes.map((note) => {
          const x = 58 + (note.time / duration) * (width - 110)
          const y = 42 + note.stringIndex * 34
          const active = currentTime >= note.time && currentTime <= note.time + note.duration
          const selected = selectedNoteId === note.id
          return (
            <g
              className={[
                'tab-note',
                active ? 'active' : '',
                selected ? 'selected' : '',
              ].filter(Boolean).join(' ')}
              key={note.id}
              onClick={() => onNoteSelect(note)}
            >
              <rect x={x - 13} y={y - 15} width="28" height="26" rx="5" />
              <text x={x + 1} y={y + 5} textAnchor="middle">
                {note.fret}
              </text>
            </g>
          )
        })}
        <line x1={playheadX} x2={playheadX} y1="25" y2="232" className="playhead" />
      </svg>
    </div>
  )
}

function Fretboard({ activeNote, onAudition }) {
  const frets = Array.from({ length: 13 }, (_, index) => index)
  return (
    <div className="fretboard" aria-label="吉他指板">
      <div className="fret-row fret-head">
        <span />
        {frets.map((fret) => (
          <span key={fret}>{fret}</span>
        ))}
      </div>
      {STRINGS.map((string, stringIndex) => (
        <div className="fret-row" key={string.name}>
          <span className="string-name">{string.name}</span>
          {frets.map((fret) => {
            const isActive = activeNote?.stringIndex === stringIndex && activeNote?.fret === fret
            return (
              <button
                className={isActive ? 'fret active' : 'fret'}
                key={fret}
                type="button"
                aria-label={`${string.name} 弦 ${fret} 品`}
                onClick={() =>
                  onAudition({
                    midi: string.midi + fret,
                    stringIndex,
                    fret,
                    duration: 0.7,
                  })
                }
              >
                {isActive ? '●' : ''}
              </button>
            )
          })}
        </div>
      ))}
    </div>
  )
}

function NoteEditor({
  canRedo,
  canUndo,
  selectedNote,
  canMergeNext,
  onDelete,
  onMergeNext,
  onNudge,
  onRedo,
  onSelectNext,
  onSelectPrevious,
  onUndo,
  onUpdate,
}) {
  if (!selectedNote) {
    return (
      <div className="editor-empty">
        <span className="control-label">谱面编辑</span>
        <strong>点击 TAB 音符开始校谱</strong>
        <div className="editor-nav">
          <button disabled={!canUndo} type="button" onClick={onUndo}>
            撤销
          </button>
          <button disabled={!canRedo} type="button" onClick={onRedo}>
            重做
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="editor-panel">
      <div className="editor-head">
        <span className="control-label">谱面编辑</span>
        <strong>
          {selectedNote.note} · {STRINGS[selectedNote.stringIndex]?.name} 弦 {selectedNote.fret} 品
        </strong>
      </div>

      <div className="editor-nav">
        <button type="button" onClick={onSelectPrevious}>
          上一个
        </button>
        <button type="button" onClick={onSelectNext}>
          下一个
        </button>
        <button disabled={!canUndo} type="button" onClick={onUndo}>
          撤销
        </button>
        <button disabled={!canRedo} type="button" onClick={onRedo}>
          重做
        </button>
      </div>

      <div className="editor-grid">
        <label>
          <span>弦</span>
          <select
            value={selectedNote.stringIndex}
            onChange={(event) => onUpdate({ stringIndex: Number(event.target.value) })}
          >
            {STRINGS.map((string, index) => {
              const fret = selectedNote.midi - string.midi
              return (
                <option disabled={fret < 0 || fret > 19} key={string.name} value={index}>
                  {string.name}
                </option>
              )
            })}
          </select>
        </label>
        <label>
          <span>品</span>
          <input
            min="0"
            max="19"
            step="1"
            type="number"
            value={selectedNote.fret}
            onChange={(event) => onUpdate({ fret: Number(event.target.value) })}
          />
        </label>
        <label>
          <span>开始</span>
          <input
            min="0"
            step="0.05"
            type="number"
            value={selectedNote.time.toFixed(2)}
            onChange={(event) => onUpdate({ time: Number(event.target.value) })}
          />
        </label>
        <label>
          <span>时值</span>
          <input
            min="0.05"
            step="0.05"
            type="number"
            value={selectedNote.duration.toFixed(2)}
            onChange={(event) => onUpdate({ duration: Number(event.target.value) })}
          />
        </label>
      </div>

      <div className="editor-actions">
        <button type="button" onClick={() => onNudge({ fret: -1 })}>
          -1 品
        </button>
        <button type="button" onClick={() => onNudge({ fret: 1 })}>
          +1 品
        </button>
        <button type="button" onClick={() => onNudge({ duration: -0.1 })}>
          缩短
        </button>
        <button type="button" onClick={() => onNudge({ duration: 0.1 })}>
          延长
        </button>
        <button disabled={!canMergeNext} type="button" onClick={onMergeNext}>
          合并
        </button>
        <button className="danger" type="button" onClick={onDelete}>
          删除
        </button>
      </div>
    </div>
  )
}

function encodeVariableLength(value) {
  const bytes = [value & 0x7f]
  let remaining = value >> 7
  while (remaining > 0) {
    bytes.unshift((remaining & 0x7f) | 0x80)
    remaining >>= 7
  }
  return bytes
}

function textBytes(text) {
  return [...text].map((char) => char.charCodeAt(0))
}

function numberBytes(value, length) {
  return Array.from({ length }, (_, index) => (value >> ((length - index - 1) * 8)) & 0xff)
}

function buildMidiFile(tab) {
  const ticksPerQuarter = 480
  const tempoMicroseconds = Math.round(60000000 / Math.max(40, tab.tempo))
  const events = []

  tab.notes.forEach((note) => {
    const startTick = Math.round(note.time * (tab.tempo / 60) * ticksPerQuarter)
    const endTick = Math.max(
      startTick + 1,
      Math.round((note.time + note.duration) * (tab.tempo / 60) * ticksPerQuarter),
    )
    events.push({ tick: startTick, order: 1, bytes: [0x90, note.midi, 88] })
    events.push({ tick: endTick, order: 0, bytes: [0x80, note.midi, 0] })
  })

  events.sort((a, b) => a.tick - b.tick || a.order - b.order)

  const track = [
    0x00,
    0xff,
    0x51,
    0x03,
    ...numberBytes(tempoMicroseconds, 3),
    0x00,
    0xc0,
    0x18,
  ]
  let previousTick = 0
  for (const event of events) {
    track.push(...encodeVariableLength(event.tick - previousTick), ...event.bytes)
    previousTick = event.tick
  }
  track.push(0x00, 0xff, 0x2f, 0x00)

  return new Uint8Array([
    ...textBytes('MThd'),
    ...numberBytes(6, 4),
    ...numberBytes(0, 2),
    ...numberBytes(1, 2),
    ...numberBytes(ticksPerQuarter, 2),
    ...textBytes('MTrk'),
    ...numberBytes(track.length, 4),
    ...track,
  ])
}

function downloadBlob(content, filename, type) {
  const blob = content instanceof Blob ? content : new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

function App() {
  const [tab, setTab] = useState(buildDemoTab)
  const [status, setStatus] = useState('导入音频后会自动生成可演奏吉他谱')
  const [isAnalyzing, setIsAnalyzing] = useState(false)
  const [analysisProgress, setAnalysisProgress] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [speed, setSpeed] = useState(1)
  const [metronome, setMetronome] = useState(true)
  const [modeKey, setModeKey] = useState('playable')
  const [selectedNoteId, setSelectedNoteId] = useState(null)
  const [undoStack, setUndoStack] = useState([])
  const [redoStack, setRedoStack] = useState([])
  const [sourceUrl, setSourceUrl] = useState('/test-track.mp3')
  const audioContextRef = useRef(null)
  const timersRef = useRef([])
  const scheduledNodesRef = useRef([])
  const startedAtRef = useRef(0)
  const rafRef = useRef(null)
  const sourceObjectUrlRef = useRef(null)
  const lastFileRef = useRef(null)

  const activeNote = useMemo(
    () =>
      tab.notes.find(
        (note) => currentTime >= note.time && currentTime <= note.time + note.duration,
      ),
    [currentTime, tab.notes],
  )
  const selectedNote = useMemo(
    () => tab.notes.find((note) => note.id === selectedNoteId) ?? null,
    [selectedNoteId, tab.notes],
  )
  const selectedNoteIndex = selectedNote
    ? tab.notes.findIndex((note) => note.id === selectedNote.id)
    : -1
  const canMergeNext = selectedNoteIndex >= 0 && selectedNoteIndex < tab.notes.length - 1

  useEffect(() => {
    return () => {
      stopPlayback()
      if (sourceObjectUrlRef.current) URL.revokeObjectURL(sourceObjectUrlRef.current)
    }
  }, [])

  function getAudioContext() {
    if (!audioContextRef.current || audioContextRef.current.state === 'closed') {
      audioContextRef.current = new AudioContext()
    }
    return audioContextRef.current
  }

  function clearTimers() {
    timersRef.current.forEach((timer) => clearTimeout(timer))
    timersRef.current = []
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = null
    scheduledNodesRef.current.forEach((node) => {
      try {
        node.stop()
      } catch {
        // Node may have already stopped.
      }
    })
    scheduledNodesRef.current = []
  }

  function pluck(note, when = 0, duration = 0.55) {
    const context = getAudioContext()
    const start = context.currentTime + when
    const frequency = midiToFrequency(note.midi)
    const stringIndex = note.stringIndex ?? 2
    const fret = note.fret ?? 5
    const stringPeriod = 1 / frequency
    const sustain = clamp(duration * 1.45, 0.38, 2.4)
    const brightness = clamp(3600 - fret * 90 + (5 - stringIndex) * 120, 1200, 4200)
    const noiseLength = Math.max(8, Math.floor(context.sampleRate * Math.min(0.032, stringPeriod * 10)))
    const noiseBuffer = context.createBuffer(1, noiseLength, context.sampleRate)
    const data = noiseBuffer.getChannelData(0)

    for (let index = 0; index < noiseLength; index += 1) {
      const decay = 1 - index / noiseLength
      data[index] = (Math.random() * 2 - 1) * decay * decay
    }

    const pick = context.createBufferSource()
    const directGain = context.createGain()
    const stringDelay = context.createDelay(1)
    const feedback = context.createGain()
    const damping = context.createBiquadFilter()
    const bodyLow = context.createBiquadFilter()
    const bodyHigh = context.createBiquadFilter()
    const output = context.createGain()
    const pan = context.createStereoPanner()

    pick.buffer = noiseBuffer
    directGain.gain.setValueAtTime(0.22, start)
    stringDelay.delayTime.setValueAtTime(stringPeriod, start)
    feedback.gain.setValueAtTime(clamp(0.88 - fret * 0.006 + duration * 0.025, 0.74, 0.91), start)
    damping.type = 'lowpass'
    damping.frequency.setValueAtTime(brightness, start)
    damping.Q.setValueAtTime(0.7, start)
    bodyLow.type = 'lowpass'
    bodyLow.frequency.setValueAtTime(5200, start)
    bodyHigh.type = 'highpass'
    bodyHigh.frequency.setValueAtTime(82, start)
    pan.pan.setValueAtTime((stringIndex - 2.5) * -0.08, start)

    output.gain.setValueAtTime(0.0001, start)
    output.gain.exponentialRampToValueAtTime(0.68, start + 0.006)
    output.gain.exponentialRampToValueAtTime(0.11, start + Math.min(0.16, sustain * 0.35))
    output.gain.exponentialRampToValueAtTime(0.0001, start + sustain)

    pick.connect(directGain)
    pick.connect(stringDelay)
    directGain.connect(bodyLow)
    stringDelay.connect(damping)
    damping.connect(feedback)
    feedback.connect(stringDelay)
    damping.connect(bodyLow)
    bodyLow.connect(bodyHigh)
    bodyHigh.connect(output)
    output.connect(pan)
    pan.connect(context.destination)

    let disconnected = false
    const disconnectVoice = () => {
      if (disconnected) return
      disconnected = true
      try {
        pick.disconnect()
        directGain.disconnect()
        stringDelay.disconnect()
        feedback.disconnect()
        damping.disconnect()
        bodyLow.disconnect()
        bodyHigh.disconnect()
        output.disconnect()
        pan.disconnect()
      } catch {
        // Nodes may already be disconnected during stop.
      }
    }
    const voice = {
      stop() {
        try {
          pick.stop()
        } catch {
          // Source may have already stopped.
        }
        output.gain.cancelScheduledValues(context.currentTime)
        output.gain.setTargetAtTime(0.0001, context.currentTime, 0.012)
        window.setTimeout(disconnectVoice, 90)
      },
    }

    pick.start(start)
    pick.stop(start + noiseLength / context.sampleRate + 0.01)
    scheduledNodesRef.current.push(voice)
    pick.onended = () => {
      scheduledNodesRef.current = scheduledNodesRef.current.filter((node) => node !== voice)
      window.setTimeout(disconnectVoice, Math.ceil(sustain * 1000) + 40)
    }
  }

  function clickBeat(when) {
    const context = getAudioContext()
    const oscillator = context.createOscillator()
    const gain = context.createGain()
    const start = context.currentTime + when
    oscillator.type = 'square'
    oscillator.frequency.setValueAtTime(1280, start)
    gain.gain.setValueAtTime(0.0001, start)
    gain.gain.exponentialRampToValueAtTime(0.22, start + 0.004)
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.055)
    oscillator.connect(gain)
    gain.connect(context.destination)
    oscillator.start(start)
    oscillator.stop(start + 0.07)
    scheduledNodesRef.current.push(oscillator)
    oscillator.onended = () => {
      scheduledNodesRef.current = scheduledNodesRef.current.filter((node) => node !== oscillator)
    }
  }

  function stopPlayback() {
    clearTimers()
    setIsPlaying(false)
  }

  async function startPlayback() {
    stopPlayback()
    const context = getAudioContext()
    if (context.state === 'suspended') await context.resume()
    setIsPlaying(true)
    setCurrentTime(0)
    startedAtRef.current = performance.now()

    tab.notes.forEach((note) => {
      pluck(note, note.time / speed, Math.max(0.18, note.duration / speed))
    })

    if (metronome) {
      const beatLength = 60 / Math.max(40, tab.tempo) / speed
      for (let beat = 0; beat * beatLength < tab.duration / speed + 1; beat += 1) {
        clickBeat(beat * beatLength)
      }
    }

    const tick = () => {
      const elapsed = ((performance.now() - startedAtRef.current) / 1000) * speed
      setCurrentTime(elapsed)
      if (elapsed < tab.duration + 0.2) {
        rafRef.current = requestAnimationFrame(tick)
      } else {
        setIsPlaying(false)
      }
    }
    rafRef.current = requestAnimationFrame(tick)
  }

  function refreshEditedTab(updater, nextSelectedId = selectedNoteId) {
    setTab((previousTab) => {
      const nextNotes = sortAndReindexNotes(updater(previousTab.notes))
      const nextDuration = Math.max(
        previousTab.duration,
        ...nextNotes.map((note) => note.time + note.duration),
        1,
      )
      const previousEngine = previousTab.diagnostics?.engine ?? 'Manual'
      const cleanEngine = previousEngine.replace(' + Manual edit', '')
      const nextTab = {
        ...previousTab,
        duration: nextDuration,
        notes: nextNotes,
        diagnostics: buildDiagnostics(
          nextNotes,
          nextDuration,
          `${cleanEngine} + Manual edit`,
          previousTab.diagnostics?.modeKey ?? modeKey,
          previousTab.diagnostics?.sourceEvents ?? nextNotes.length,
        ),
      }
      setUndoStack((history) => [...history.slice(-19), previousTab])
      setRedoStack([])
      window.__GUITAR_TAB_AI_RESULT__ = nextTab
      return nextTab
    })
    setSelectedNoteId(nextSelectedId)
  }

  function updateSelectedNote(patch) {
    if (!selectedNote) return
    const nextSelectedId = selectedNote.id
    refreshEditedTab((notes) =>
      notes.map((note) => {
        if (note.id !== selectedNote.id) return note
        const nextNote = { ...note }

        if (Number.isFinite(patch.stringIndex)) {
          const nextStringIndex = clamp(patch.stringIndex, 0, STRINGS.length - 1)
          const nextFret = nextNote.midi - STRINGS[nextStringIndex].midi
          if (nextFret >= 0 && nextFret <= 19) {
            nextNote.stringIndex = nextStringIndex
            nextNote.fret = nextFret
          }
        }

        if (Number.isFinite(patch.fret)) {
          nextNote.fret = clamp(Math.round(patch.fret), 0, 19)
          nextNote.midi = STRINGS[nextNote.stringIndex].midi + nextNote.fret
          nextNote.note = midiToName(nextNote.midi)
        }

        if (Number.isFinite(patch.time)) nextNote.time = clamp(patch.time, 0, tab.duration)
        if (Number.isFinite(patch.duration)) nextNote.duration = clamp(patch.duration, 0.05, 8)

        return nextNote
      }),
      nextSelectedId,
    )
  }

  function nudgeSelectedNote(delta) {
    if (!selectedNote) return
    updateSelectedNote({
      fret: Number.isFinite(delta.fret) ? selectedNote.fret + delta.fret : undefined,
      duration: Number.isFinite(delta.duration)
        ? selectedNote.duration + delta.duration
        : undefined,
    })
  }

  function deleteSelectedNote() {
    if (!selectedNote) return
    const nextSelection =
      tab.notes[selectedNoteIndex + 1]?.id ?? tab.notes[selectedNoteIndex - 1]?.id ?? null
    refreshEditedTab((notes) => notes.filter((note) => note.id !== selectedNote.id), nextSelection)
    setStatus(`已删除 ${selectedNote.note} · ${selectedNote.fret} 品`)
  }

  function mergeSelectedWithNext() {
    if (!selectedNote || !canMergeNext) return
    const nextNote = tab.notes[selectedNoteIndex + 1]
    refreshEditedTab((notes) =>
      notes
        .map((note) => {
          if (note.id !== selectedNote.id) return note
          return {
            ...note,
            duration: Math.max(
              note.duration,
              nextNote.time + nextNote.duration - note.time,
            ),
            confidence: Math.max(note.confidence ?? 0, nextNote.confidence ?? 0),
          }
        })
        .filter((note) => note.id !== nextNote.id),
    )
    setStatus(`已合并 ${selectedNote.note} 与下一个音符`)
  }

  function selectRelativeNote(offset) {
    if (!tab.notes.length) return
    const fallbackIndex = offset > 0 ? 0 : tab.notes.length - 1
    const nextIndex =
      selectedNoteIndex >= 0
        ? clamp(selectedNoteIndex + offset, 0, tab.notes.length - 1)
        : fallbackIndex
    const note = tab.notes[nextIndex]
    setSelectedNoteId(note.id)
    setCurrentTime(note.time)
  }

  function undoEdit() {
    setUndoStack((history) => {
      const previousTab = history.at(-1)
      if (!previousTab) return history
      setRedoStack((future) => [tab, ...future.slice(0, 19)])
      setTab(previousTab)
      setSelectedNoteId(null)
      window.__GUITAR_TAB_AI_RESULT__ = previousTab
      setStatus('已撤销上一步编辑')
      return history.slice(0, -1)
    })
  }

  function redoEdit() {
    setRedoStack((future) => {
      const nextTab = future[0]
      if (!nextTab) return future
      setUndoStack((history) => [...history.slice(-19), tab])
      setTab(nextTab)
      setSelectedNoteId(null)
      window.__GUITAR_TAB_AI_RESULT__ = nextTab
      setStatus('已重做编辑')
      return future.slice(1)
    })
  }

  async function analyzeSelectedFile(file, requestedModeKey = modeKey) {
    if (!file) return
    setIsAnalyzing(true)
    setAnalysisProgress(0)
    setStatus('正在解码音频并识别旋律...')
    stopPlayback()
    try {
      const result = await analyzeAudioFile(file, requestedModeKey, (progress) => {
        setAnalysisProgress(progress)
        setStatus(`正在识别音高与节奏：${progress}%`)
      })
      if (result.notes.length === 0) {
        setStatus('没有识别到稳定旋律，已保留示例谱。可以试试更清晰的单音旋律音频。')
      } else {
        setTab(result)
        setSelectedNoteId(null)
        setUndoStack([])
        setRedoStack([])
        setCurrentTime(0)
        window.__GUITAR_TAB_AI_RESULT__ = result
        const confidence = Math.round(result.diagnostics.confidence * 100)
        const coverage = Math.round(result.diagnostics.playableCoverage * 100)
        setStatus(
          `已生成 ${result.notes.length} 个音符，模式 ${result.diagnostics.mode}，估计速度 ${result.tempo} BPM，置信度 ${confidence}%，覆盖率 ${coverage}%`,
        )
      }
    } catch (error) {
      setStatus(`分析失败：${error.message}`)
    } finally {
      setIsAnalyzing(false)
      setAnalysisProgress(100)
    }
  }

  async function handleFile(event) {
    const file = event.target.files?.[0]
    if (!file) return
    lastFileRef.current = file
    if (sourceObjectUrlRef.current) URL.revokeObjectURL(sourceObjectUrlRef.current)
    const url = URL.createObjectURL(file)
    sourceObjectUrlRef.current = url
    setSourceUrl(url)
    try {
      await analyzeSelectedFile(file)
    } finally {
      event.target.value = ''
    }
  }

  async function analyzeFixture() {
    const response = await fetch('/test-track.mp3')
    const blob = await response.blob()
    const file = new File([blob], 'test-track.mp3', { type: 'audio/mpeg' })
    lastFileRef.current = file
    if (sourceObjectUrlRef.current) {
      URL.revokeObjectURL(sourceObjectUrlRef.current)
      sourceObjectUrlRef.current = null
    }
    setSourceUrl('/test-track.mp3')
    await analyzeSelectedFile(file)
  }

  function changeTranscriptionMode(nextModeKey) {
    if (nextModeKey === modeKey) return
    setModeKey(nextModeKey)
    if (!lastFileRef.current) {
      setStatus(`已切换为${TRANSCRIPTION_MODES[nextModeKey].label}，下一次导入或测试样例时生效`)
      return
    }
    if (isAnalyzing) return
    analyzeSelectedFile(lastFileRef.current, nextModeKey)
  }

  const tabText = useMemo(() => {
    const slots = Math.max(24, Math.ceil(tab.duration * 3))
    return STRINGS.map((string, stringIndex) => {
      const cells = Array.from({ length: slots }, () => '--')
      tab.notes
        .filter((note) => note.stringIndex === stringIndex)
        .forEach((note) => {
          const slot = Math.min(slots - 1, Math.round((note.time / tab.duration) * (slots - 1)))
          cells[slot] = String(note.fret).padStart(2, '-')
        })
      return `${string.name}|${cells.join('')}`
    }).join('\n')
  }, [tab])

  function exportJson() {
    const json = JSON.stringify(tab, null, 2)
    downloadBlob(json, `${tab.fileName || 'guitar-tab-ai'}.json`, 'application/json')
  }

  function exportTab() {
    downloadBlob(tabText, `${tab.fileName || 'guitar-tab-ai'}.txt`, 'text/plain;charset=utf-8')
  }

  function exportMidi() {
    downloadBlob(buildMidiFile(tab), `${tab.fileName || 'guitar-tab-ai'}.mid`, 'audio/midi')
  }

  return (
    <main className="app-shell">
      <section className="workbench">
        <header className="topbar">
          <div>
            <p className="product">Guitar Tab AI</p>
            <h1>自动识别音乐文件并生成可演奏吉他谱</h1>
          </div>
          <label className="file-button">
            <input accept="audio/*" type="file" onChange={handleFile} />
            导入音频
          </label>
          <button className="file-button" type="button" onClick={analyzeFixture}>
            测试样例
          </button>
        </header>

        <section className="analysis-strip">
          <div>
            <span className="metric-label">当前曲目</span>
            <strong>{tab.fileName}</strong>
          </div>
          <div>
            <span className="metric-label">估计速度</span>
            <strong>{tab.tempo} BPM</strong>
          </div>
          <div>
            <span className="metric-label">可演奏音符</span>
            <strong>{tab.notes.length}</strong>
          </div>
          <div>
            <span className="metric-label">置信度</span>
            <strong>{Math.round((tab.diagnostics?.confidence ?? 0) * 100)}%</strong>
          </div>
          <div>
            <span className="metric-label">转录引擎</span>
            <strong>{tab.diagnostics?.engine ?? '未知'}</strong>
          </div>
          <div>
            <span className="metric-label">转谱模式</span>
            <strong>{tab.diagnostics?.mode ?? TRANSCRIPTION_MODES.playable.label}</strong>
          </div>
          <div>
            <span className="metric-label">状态</span>
            <strong>{isAnalyzing ? `${status} (${analysisProgress}%)` : status}</strong>
          </div>
        </section>

        {tab.diagnostics?.warnings?.length > 0 ? (
          <section className="warning-strip" aria-label="转谱诊断">
            {tab.diagnostics.warnings.map((warning) => (
              <span key={warning}>{warning}</span>
            ))}
          </section>
        ) : null}

        <section className="source-audio">
          <span className="metric-label">原音频对照</span>
          <audio controls src={sourceUrl} />
        </section>

        <section className="stage">
          <div className="score-panel">
            <div className="panel-title">
              <div>
                <span>实时吉他谱</span>
                <strong>{activeNote ? `${activeNote.note} · ${activeNote.fret} 品` : '等待演奏'}</strong>
              </div>
              <div className="transport">
                <button type="button" onClick={isPlaying ? stopPlayback : startPlayback}>
                  {isPlaying ? '停止' : '演奏'}
                </button>
                <button type="button" onClick={() => activeNote && pluck(activeNote)}>
                  试听当前音
                </button>
              </div>
            </div>
            <TabLines
              notes={tab.notes}
              currentTime={currentTime}
              selectedNoteId={selectedNoteId}
              onNoteSelect={(note) => {
                setSelectedNoteId(note.id)
                setCurrentTime(note.time)
                pluck(note)
              }}
            />
          </div>

          <aside className="control-panel">
            <NoteEditor
              canRedo={redoStack.length > 0}
              canMergeNext={canMergeNext}
              canUndo={undoStack.length > 0}
              selectedNote={selectedNote}
              onDelete={deleteSelectedNote}
              onMergeNext={mergeSelectedWithNext}
              onNudge={nudgeSelectedNote}
              onRedo={redoEdit}
              onSelectNext={() => selectRelativeNote(1)}
              onSelectPrevious={() => selectRelativeNote(-1)}
              onUndo={undoEdit}
              onUpdate={updateSelectedNote}
            />
            <div className="control-block">
              <span className="control-label">转谱模式</span>
              <div className="mode-tabs" role="tablist" aria-label="转谱模式">
                {Object.entries(TRANSCRIPTION_MODES).map(([key, mode]) => (
                  <button
                    className={modeKey === key ? 'active' : ''}
                    key={key}
                    type="button"
                    onClick={() => changeTranscriptionMode(key)}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="control-block">
              <span className="control-label">演奏速度</span>
              <input
                min="0.5"
                max="1.5"
                step="0.05"
                type="range"
                value={speed}
                onChange={(event) => setSpeed(Number(event.target.value))}
              />
              <strong>{Math.round(speed * 100)}%</strong>
            </div>
            <label className="toggle">
              <input
                checked={metronome}
                type="checkbox"
                onChange={(event) => setMetronome(event.target.checked)}
              />
              <span>节拍器</span>
            </label>
            <div className="progress">
              <span>{currentTime.toFixed(1)}s</span>
              <progress max={tab.duration} value={Math.min(currentTime, tab.duration)} />
              <span>{tab.duration.toFixed(1)}s</span>
            </div>
            <div className="export-actions">
              <button type="button" onClick={exportTab}>
                TAB
              </button>
              <button type="button" onClick={exportJson}>
                JSON
              </button>
              <button type="button" onClick={exportMidi}>
                MIDI
              </button>
            </div>
          </aside>
        </section>

        <section className="lower-grid">
          <div className="fret-panel">
            <div className="panel-title compact">
              <span>实时指板</span>
              <strong>标准调弦 E A D G B e</strong>
            </div>
            <Fretboard activeNote={activeNote} onAudition={pluck} />
          </div>

          <div className="export-panel">
            <div className="panel-title compact">
              <span>文本谱</span>
              <strong>可复制到谱面编辑器</strong>
            </div>
            <pre>{tabText}</pre>
          </div>
        </section>
      </section>
    </main>
  )
}

export default App
