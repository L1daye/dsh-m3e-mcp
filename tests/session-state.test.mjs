import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  GLOBAL_SESSION, normalizeSessionState, readSessionSurface, writeSessionSurface, isSessionEnabled, enabledSessionIds,
} from '../host/session-state.js'

test('new and malformed state default to an empty session map', () => {
  assert.deepEqual(normalizeSessionState(null), { sessions: {} })
  assert.deepEqual(normalizeSessionState({ sessions: [] }), { sessions: {} })
  assert.deepEqual(normalizeSessionState({ other: 1 }).other, 1)
})

test('every Session starts off', () => {
  const state = normalizeSessionState({})
  assert.deepEqual(readSessionSurface(state, 's1'), { sessionId: 's1', surface: 'off', enabled: false, updatedAt: null })
  assert.equal(isSessionEnabled(state, 's1'), false)
})

test('write one Session does not change another', () => {
  const state = normalizeSessionState({})
  const at = new Date('2026-12-06T00:00:00.000Z')
  writeSessionSurface(state, 's1', 'on', at)
  assert.equal(isSessionEnabled(state, 's1'), true)
  assert.equal(isSessionEnabled(state, 's2'), false)
  assert.equal(readSessionSurface(state, 's1').updatedAt, at.toISOString())
  assert.deepEqual(enabledSessionIds(state), ['s1'])
})

test('turning one Session off leaves another on', () => {
  const state = normalizeSessionState({})
  writeSessionSurface(state, 's1', 'on')
  writeSessionSurface(state, 's2', 'on')
  writeSessionSurface(state, 's1', 'off')
  assert.equal(isSessionEnabled(state, 's1'), false)
  assert.equal(isSessionEnabled(state, 's2'), true)
  assert.deepEqual(enabledSessionIds(state), ['s2'])
})

test('empty session id uses the direct-call pseudo-session', () => {
  const state = normalizeSessionState({})
  writeSessionSurface(state, '', 'on')
  assert.equal(readSessionSurface(state, GLOBAL_SESSION).surface, 'on')
})
