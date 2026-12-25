// Run: node --test test/
// The plugin's imports only resolve inside Hermes, so load it with them stubbed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const src = readFileSync(new URL('../desktop/plugin.js', import.meta.url), 'utf8').replace(
  /^import[\s\S]*?from '[^']+'$/gm,
  ''
)
const m = await import('data:text/javascript,' + encodeURIComponent(src))

const NOW = 1_800_000_000
const row = (id, extra = {}) => ({ id, profile: 'default', source: 'local', title: id, message_count: 2, last_active: NOW - 100, ...extra })
const places = (rows, opts = {}) => {
  const g = m.groupThreads(rows, { now: NOW, ...opts })
  return Object.fromEntries(Object.entries(g).filter(([, v]) => v.length).map(([k, v]) => [k, v.map(r => r.id)]))
}

test('live status decides the group', () => {
  const live = { a: 'waiting', b: 'working', c: 'starting', d: 'idle' }
  assert.deepEqual(places(['a', 'b', 'c', 'd', 'e'].map(x => row(x)), { live }), { needs: ['a'], working: ['b', 'c'], done: ['d', 'e'] })
})

test('a settled thread stays settled until a new message', () => {
  const marks = { 'default:a': { at: NOW - 100 } }
  assert.deepEqual(places([row('a')], { marks }), { settled: ['a'] })
  assert.deepEqual(places([row('a', { last_active: NOW })], { marks }), { done: ['a'] })
  assert.deepEqual(places([row('a')], { marks, live: { a: 'working' } }), { working: ['a'] })
})

test('a snooze ends at its time, not before', () => {
  const at = NOW - 100
  assert.deepEqual(places([row('a')], { marks: { 'default:a': { at, until: NOW + 1 } } }), { snoozed: ['a'] })
  assert.deepEqual(places([row('a')], { marks: { 'default:a': { at, until: NOW } } }), { done: ['a'] })
})

test('marks and live status survive a compressed chat changing id', () => {
  const tip = row('new', { _lineage_root_id: 'old', _lineage_ids: ['old', 'mid', 'new'] })
  assert.deepEqual(places([tip], { marks: { 'default:old': { at: NOW } } }), { settled: ['new'] })
  assert.deepEqual(places([tip], { live: { mid: 'working' } }), { working: ['new'] })
})

test('the same id under two agents is two threads', () => {
  const rows = [row('a'), row('a', { profile: 'finance' })]
  assert.deepEqual(places(rows, { marks: { 'finance:a': { at: NOW } } }), { done: ['a'], settled: ['a'] })
})

test('automated, archived, hidden, empty and repeated rows are left out', () => {
  const rows = [
    row('keep'), row('keep'), row('tg', { source: 'telegram' }), row('cron', { source: 'cron' }), row('kan', { source: 'kanban' }),
    row('arch', { archived: true }), row('hid', { hidden: true }), row('empty', { message_count: 0 })
  ]
  assert.deepEqual(places(rows), { done: ['keep', 'tg'] })
})

test('agent filter and search, including by agent name', () => {
  const rows = [row('Invoice run', { profile: 'finance' }), row('Fix login')]
  const nameOf = id => ({ finance: 'Finance', default: 'Hermes' })[id]
  assert.deepEqual(places(rows, { agent: 'finance' }), { done: ['Invoice run'] })
  assert.deepEqual(places(rows, { query: 'hermes', nameOf }), { done: ['Fix login'] })
  assert.deepEqual(places(rows, { query: 'INVOICE', nameOf }), { done: ['Invoice run'] })
})

test('newest activity first', () => {
  assert.deepEqual(places([row('old', { last_active: NOW - 200 }), row('new')]), { done: ['new', 'old'] })
})

test('snooze times are always in the future, Monday included', () => {
  for (let day = 20; day < 27; day++) {
    const ms = new Date(2026, 11, day, 23, 30).getTime()
    const options = m.snoozeOptions(ms)
    for (const o of options) assert.ok(o.until > ms / 1000, `${o.label} from Dec ${day}`)
    assert.equal(new Date(options[2].until * 1000).getDay(), 1)
  }
})

test('titles and ages', () => {
  assert.equal(m.titleOf({ title: null, preview: ' hi\n there ' }), 'hi there')
  assert.equal(m.titleOf({}), 'Untitled thread')
  assert.deepEqual([0, 60, 3600, 86400].map(s => m.ago(NOW - s, NOW)), ['now', '1m', '1h', '1d'])
})

test('only agents with a turn in flight are re-read quickly', () => {
  assert.deepEqual(m.busyAgents({ a: { x: 'idle' }, b: { x: 'idle', y: 'working' }, c: {}, d: { z: 'waiting' } }), ['b', 'd'])
})

test('a remote agent is opened on the connected machine, never another with the same name', () => {
  const routes = [
    { connectionId: 'other', profile: 'finance', targetProfile: 'finance' },
    { connectionId: 'mini', profile: 'finance', targetProfile: 'finance' }
  ]
  assert.equal(m.pickRoute(routes, 'mini', 'finance'), routes[1])
  assert.equal(m.pickRoute(routes, 'mini', 'buddy'), null)
})

test('working threads split by agent, in name order', () => {
  const rows = [row('a', { profile: 'zed' }), row('b', { profile: 'x1' }), row('c', { profile: 'zed' })]
  const groups = m.byAgentName(rows, id => ({ x1: 'Finance', zed: 'Accounts' })[id])
  assert.deepEqual(groups.map(g => [g.name, g.rows.map(r => r.id)]), [['Accounts', ['a', 'c']], ['Finance', ['b']]])
  assert.deepEqual(m.byAgentName([]), [])
})


/** Stands in for Hermes, with the limits `session.list` really has. Records calls, and fails the ones named in `fail`. */
function fakeHost({ fail = [], live = [], stored = [] } = {}) {
  const calls = []
  const errors = []
  const answer = (name, value) => {
    calls.push(name)
    if (fail.includes(name)) throw new Error(`${name} failed`)
    return value
  }
  globalThis.host = {
    activeConnectionId: () => 'local',
    request: async (method, params) => {
      if (method !== 'session.list') return answer(method, { stored_session_id: 'branch' })
      if (!(params.limit >= 1 && params.limit <= 200)) throw new Error('invalid_params')
      if (params.scope !== 'stored') return answer('list live', { sessions: live })
      // Like Hermes, a page is cut before anyone filters it.
      const from = Number(params.cursor || 0)
      const next = from + params.limit
      return answer('list stored', { sessions: stored.slice(from, next), next_cursor: next < stored.length ? String(next) : null })
    },
    openSession: async id => answer('open', id),
    notifyError: (e, text) => errors.push(text)
  }
  return { calls, errors }
}

const listedChat = (id, ago) => ({ id, title: id, source: 'desktop', message_count: 4, last_active_at: NOW - ago })
const scheduled = Array.from({ length: 500 }, (_, i) => row(`cron${i}`, { source: 'cron' }))

test('chats pushed out of the list by scheduled runs still show', async () => {
  const { calls } = fakeHost({ live: [listedChat('old', 9)], stored: [listedChat('idle', 60), { ...listedChat('run', 1), source: 'cron' }] })
  // The live feed also reports hidden chats; `session.list` does not, so they stay out.
  const extra = await m.findUnlisted('finance', scheduled, [{ id: 'old', source: 'desktop' }, { id: 'hidden', source: 'desktop' }])
  assert.deepEqual(calls, ['list live', 'list stored'])
  assert.deepEqual(extra.map(r => [r.id, r.profile, r.last_active]), [['old', 'finance', NOW - 9], ['idle', 'finance', NOW - 60]])
  assert.deepEqual(places([...scheduled, ...extra], { live: { old: 'waiting', hidden: 'waiting' } }), { needs: ['old'], done: ['idle'] })
})

test('a page full of scheduled runs does not hide the thread behind it', async () => {
  const runs = n => Array.from({ length: n }, (_, i) => ({ ...listedChat(`run${i}`, i), source: 'cron' }))
  const { calls } = fakeHost({ stored: [...runs(200), listedChat('yesterday', 86400)] })
  assert.deepEqual((await m.findUnlisted('finance', scheduled, [])).map(r => r.id), ['yesterday'])
  assert.deepEqual(calls, ['list stored', 'list stored'])
  const endless = fakeHost({ stored: runs(5000) })
  assert.deepEqual(await m.findUnlisted('finance', scheduled, []), [])
  assert.equal(endless.calls.length, 5)
})

test('a thread Hermes does not call read is never tidied as read, until it is opened', async () => {
  fakeHost({ stored: [listedChat('unknown', 60)] })
  const [found] = await m.findUnlisted('finance', scheduled, [])
  assert.equal(m.isRead(found, -1), false)
  assert.equal(m.isRead(found, found.last_active), true)
  assert.equal(m.isRead(row('a', { unread: true }), -1), false)
  assert.equal(m.isRead(row('a', { unread: false }), -1), true)
})

test('a settled chat stays settled when the other list names it by another id', () => {
  const at = { last_active: NOW - 60 }
  const settle = r => m.changeMarks({}, m.markChanges([r], {}))
  const compressed = row('tip', { ...at, _lineage_root_id: 'root', _lineage_ids: ['root', 'tip'] })
  const reset = row('latest', { ...at, _lineage_ids: ['owner', 'latest'] })
  for (const [full, id] of [[compressed, 'tip'], [reset, 'owner'], [reset, 'latest']]) {
    const bare = row(id, at)
    assert.deepEqual(places([bare], { marks: settle(full) }), { settled: [id] })
    assert.deepEqual(places([full], { marks: settle(bare) }), { settled: [full.id] })
    assert.deepEqual(places([{ ...bare, last_active: NOW }], { marks: settle(full) }), { done: [id] })
  }
  assert.deepEqual(places([{ ...row('tip', at), profile: 'other' }], { marks: settle(compressed) }), { done: ['tip'] })
})

test('chats that are already listed do not stop the search early', async () => {
  const listed = Array.from({ length: 500 }, (_, i) => row(`chat${i}`))
  fakeHost({ stored: [...listed.slice(0, 200).map((r, i) => listedChat(r.id, i)), listedChat('older', 86400)] })
  assert.deepEqual((await m.findUnlisted('default', listed, [])).map(r => r.id), ['older'])
})

test('the newest choice wins when a chat leaves the main list and comes back', () => {
  const full = {
    compressed: row('tip', { last_active: 100, _lineage_root_id: 'root', _lineage_ids: ['root', 'tip'] }),
    reset: row('latest', { last_active: 100, _lineage_ids: ['owner', 'latest'] })
  }
  for (const [chat, ids] of [[full.compressed, ['tip', 'root']], [full.reset, ['owner', 'latest']]]) {
    for (const id of ids) {
      const settled = m.changeMarks({}, m.markChanges([chat], {}, 1))
      const movedBack = m.changeMarks(settled, m.markChanges([row(id, { last_active: 100 })], { open: true }, 2))
      assert.deepEqual(places([chat], { marks: movedBack }), { done: [chat.id] })
      const again = m.changeMarks(settled, m.markChanges([row(id, { last_active: 200 })], {}, 2))
      assert.deepEqual(places([{ ...chat, last_active: 200 }], { marks: again }), { settled: [chat.id] })
    }
  }
})

test('nothing extra is asked for when nothing can be missing', async () => {
  const { calls } = fakeHost()
  const tip = row('new', { _lineage_root_id: 'old', _lineage_ids: ['old', 'mid', 'new'] })
  assert.deepEqual(await m.findUnlisted('default', [tip], [{ id: 'mid' }, { id: 'job', source: 'cron' }]), [])
  assert.deepEqual(calls, [])
})

test('two windows keep each other\'s marks, and undo touches only its own', () => {
  const a = { at: 1 }
  const b = { at: 2 }
  let stored = m.changeMarks({}, [['x', a]])
  stored = m.changeMarks(stored, [['y', b]])
  assert.deepEqual(stored, { x: a, y: b })
  assert.deepEqual(m.changeMarks(stored, [['x', undefined, a]]), { y: b })
  // The other window has since snoozed x: undoing the settle leaves that alone.
  const snoozed = { x: { at: 1, until: 9 } }
  assert.deepEqual(m.changeMarks(snoozed, [['x', undefined, a]]), snoozed)
})

test('a thread that fails to open is not reported as opened', async () => {
  const bad = fakeHost({ fail: ['open'] })
  assert.equal(await m.openThread('default', 'a'), false)
  assert.deepEqual(bad.errors, ['Could not open this thread'])
  fakeHost()
  assert.equal(await m.openThread('default', 'a'), true)
})

test('an open replaced by a newer click is not an error', async () => {
  const { errors } = fakeHost({ fail: ['open'] })
  assert.deepEqual(await Promise.all([m.openThread('default', 'a'), m.openThread('default', 'b')]), [false, false])
  assert.deepEqual(errors, ['Could not open this thread'])
})

test('a branch that cannot be opened is reported as created, and is made once', async () => {
  const opened = fakeHost({ fail: ['open'] })
  await m.branchThread(row('a'))
  assert.deepEqual(opened.calls, ['session.branch_stored', 'open'])
  assert.match(opened.errors.join(), /was created/)
  const refused = fakeHost({ fail: ['session.branch_stored'] })
  await m.branchThread(row('a'))
  assert.deepEqual(refused.calls, ['session.branch_stored'])
  assert.deepEqual(refused.errors, ['Could not branch this thread'])
})
