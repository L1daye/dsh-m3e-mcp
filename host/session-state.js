// dsh-m3e-mcp — per-Session surface state.
//
// A switch belongs to one conversation, never to the whole Harness process. The durable file keeps
// one record per Session id; tool visibility is derived from that record at step admission, so a
// second Session cannot inherit the first one's tools. New Sessions start off.

/** Pseudo-Session used by direct/API calls that carry no Agent. */
export const GLOBAL_SESSION = '__global__'

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** Upgrade any historical state object to the sessions shape without discarding unknown keys. */
export function normalizeSessionState(raw) {
  const state = isRecord(raw) ? { ...raw } : {}
  if (!isRecord(state.sessions)) state.sessions = {}
  return state
}

/** One Session's surface: the only two positions are on and off. */
export function readSessionSurface(state, sessionId) {
  const id = String(sessionId || GLOBAL_SESSION)
  const record = isRecord(state && state.sessions) ? state.sessions[id] : undefined
  const surface = record && record.surface === 'on' ? 'on' : 'off'
  return {
    sessionId: id,
    surface,
    enabled: surface === 'on',
    updatedAt: record && typeof record.updatedAt === 'string' ? record.updatedAt : null,
  }
}

/** Persist one Session's surface and return the normalized record. */
export function writeSessionSurface(state, sessionId, surface, now = new Date()) {
  const id = String(sessionId || GLOBAL_SESSION)
  if (!isRecord(state.sessions)) state.sessions = {}
  const next = surface === 'on' ? 'on' : 'off'
  state.sessions[id] = {
    ...(isRecord(state.sessions[id]) ? state.sessions[id] : {}),
    surface: next,
    updatedAt: now.toISOString(),
  }
  return readSessionSurface(state, id)
}

export function isSessionEnabled(state, sessionId) {
  return readSessionSurface(state, sessionId).enabled
}

/** Session ids currently switched on, in stable insertion order. */
export function enabledSessionIds(state) {
  if (!isRecord(state && state.sessions)) return []
  return Object.keys(state.sessions).filter((id) => state.sessions[id] && state.sessions[id].surface === 'on')
}
