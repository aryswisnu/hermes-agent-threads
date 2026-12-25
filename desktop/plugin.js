/**
 * Agent Threads: every agent's chats in one list, grouped by what needs you.
 *
 * Settled and snoozed marks live in this plugin's own storage, so removing the
 * plugin loses nothing but those marks. New thread and Branch are the
 * only actions that write to Hermes, each through its own gateway method.
 */
import {
  AgentOrb,
  Codicon,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  host,
  KEYBINDS_AREA,
  PALETTE_AREA,
  SearchField,
  SessionStatusDot,
  Tip,
  useValue,
  writeClipboardText
} from '@hermes/plugin-sdk'
import { createElement as h, useCallback, useEffect, useMemo, useRef, useState } from 'react'

const ID = 'agent-threads'
const LIVE_MS = 3000
const LIST_MS = 30000
const PAGE = 30
// The most Hermes returns per agent. It picks them by creation date and counts scheduled runs.
const PER_AGENT = 500
// The most `session.list` accepts.
const PER_PAGE = 200
// How far back to look for threads behind scheduled runs.
const MAX_PAGES = 5
const DAY = 86400

/* ---------- logic (pure, covered by test/logic.test.mjs) ---------- */

// Runs nobody typed into. They would bury the real threads.
export const AUTOMATED = new Set(['cron', 'subagent', 'kanban', 'oneshot', 'acp', 'api_server', 'tool', 'unknown'])

const agentOf = row => row.profile || 'default'

/** Survives compression, which gives a chat a new id but keeps its root id. */
export const keyOf = row => `${agentOf(row)}:${row._lineage_root_id || row.id}`

/** Hermes' two lists can name one chat by different ids, so a mark is kept under all of them and the newest counts. */
const keysOf = row => [...new Set([row.id, row._lineage_root_id, ...(row._lineage_ids || [])])].filter(Boolean).map(id => `${agentOf(row)}:${id}`)
export const markOf = (row, marks) =>
  keysOf(row).map(key => marks[key]).filter(Boolean).sort((a, b) => (b.made || 0) - (a.made || 0))[0]
export const markChanges = (rows, mark, made = Date.now()) =>
  rows.flatMap(row => keysOf(row).map(key => [key, { at: row.last_active || 0, made, ...mark }]))

/** Only what Hermes calls read, or was opened here since it last moved. A row that does not say is not read. */
export const isRead = (row, seen) => row.unread === false || seen >= (row.last_active || 0)

export function liveStatusOf(row, live) {
  for (const id of [row.id, row._lineage_root_id, ...(row._lineage_ids || [])]) {
    const status = id && live[id]
    if (status === 'waiting') return 'needs'
    if (status === 'working' || status === 'starting') return 'working'
  }
  return null
}

/** A mark holds only until the thread moves again: a new message brings it back. */
export function placeOf(row, live, mark, now) {
  const active = liveStatusOf(row, live)
  if (active) return active
  const last = row.last_active || 0
  if (!mark || last > mark.at + 1) return 'done'
  if (mark.open) return 'done'
  if (!mark.until) return 'settled'
  return mark.until > now ? 'snoozed' : 'done'
}

export function groupThreads(rows, { live = {}, marks = {}, now, agent = 'all', query = '', nameOf = x => x }) {
  const out = { needs: [], working: [], done: [], snoozed: [], settled: [] }
  const q = query.trim().toLowerCase()
  const seen = new Set()
  for (const row of rows) {
    const key = keyOf(row)
    if (seen.has(key) || row.archived || row.hidden || AUTOMATED.has(row.source || '')) continue
    if (!row.message_count && !liveStatusOf(row, live)) continue
    seen.add(key)
    if (agent !== 'all' && agentOf(row) !== agent) continue
    const text = `${titleOf(row)} ${nameOf(agentOf(row))}`.toLowerCase()
    if (!text.includes(q)) continue
    out[placeOf(row, live, markOf(row, marks), now)].push(row)
  }
  for (const list of Object.values(out)) list.sort((a, b) => (b.last_active || 0) - (a.last_active || 0))
  return out
}

/** The rows of `more` that `rows` does not already hold, under any id a continued chat has had. */
export function unlisted(rows, more) {
  const known = new Set(rows.flatMap(row => [row.id, row._lineage_root_id, ...(row._lineage_ids || [])]))
  return more.filter(s => !AUTOMATED.has(s.source || '') && !known.has(s.id))
}

/** Changes are [key, mark, markToReplace?]. An empty mark removes it; a mark that moved on since is left alone. */
export function changeMarks(marks, changes) {
  const next = { ...marks }
  for (const [key, mark, expected] of changes) {
    if (expected && JSON.stringify(next[key]) !== JSON.stringify(expected)) continue
    if (mark) next[key] = mark
    else delete next[key]
  }
  return next
}

/** Threads split by agent, in name order so groups hold still while their threads update. */
export function byAgentName(rows, nameOf = x => x) {
  const groups = new Map()
  for (const row of rows) groups.set(agentOf(row), [...(groups.get(agentOf(row)) || []), row])
  return [...groups]
    .map(([agent, list]) => ({ agent, name: nameOf(agent), rows: list }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.agent.localeCompare(b.agent))
}

export function titleOf(row) {
  return (row.title || row.preview || '').replace(/\s+/g, ' ').trim() || 'Untitled thread'
}

export function ago(then, now) {
  const s = Math.max(0, now - (then || 0))
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < DAY) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / DAY)}d`
}

export function snoozeOptions(nowMs) {
  const at = (days, hour) => {
    const d = new Date(nowMs)
    d.setDate(d.getDate() + days)
    d.setHours(hour, 0, 0, 0)
    return d.getTime() / 1000
  }
  const toMonday = (8 - new Date(nowMs).getDay()) % 7 || 7
  return [
    { label: 'In 1 hour', until: nowMs / 1000 + 3600 },
    { label: 'Tomorrow, 9:00', until: at(1, 9) },
    { label: 'Monday, 9:00', until: at(toMonday, 9) }
  ]
}

/* ---------- data ---------- */

const nowS = () => Date.now() / 1000
const NO_THREADS = { agents: [], byAgent: {}, extra: {}, live: {}, loaded: false, error: '', listFailed: [], liveFailed: [] }

/** Agents worth re-reading every few seconds: those with a turn in flight. */
export const busyAgents = liveBy =>
  Object.keys(liveBy).filter(name => Object.values(liveBy[name]).some(status => status && status !== 'idle'))

/** The route to an agent on the connected machine; null means this computer, where the name is enough. */
export const pickRoute = (routes, connectionId, agent) =>
  routes.find(r => r.connectionId === connectionId && r.targetProfile === agent) ||
  routes.find(r => r.connectionId === connectionId && r.profile === agent) ||
  null

async function routeTo(agent) {
  const id = host.activeConnectionId()
  if (!id || id === 'local') return null
  const route = pickRoute(await host.profileRoutes(id), id, agent)
  // Without a route Hermes would look for the thread on this computer.
  if (!route) throw new Error('This agent is not reachable on the connected machine.')
  return route
}

/** Calls a gateway method on the machine and agent that own the thread. */
async function ask(profile, method, params) {
  const route = await routeTo(profile)
  return route ? host.requestProfile(route, method, { profile, ...params }) : host.request(method, { profile, ...params })
}

/** Resolves true once the thread is open, so a failed open never counts as read. */
let opens = 0
export async function openThread(profile, id, intent, failed) {
  const mine = ++opens
  try {
    const route = await routeTo(profile)
    await host.openSession(id, { profile, ...(route ? { route } : {}), ...(intent ? { intent } : {}) })
    return true
  } catch (e) {
    // Hermes rejects an open that a newer click replaced. Nothing went wrong then.
    if (failed || mine === opens) host.notifyError(e, failed || 'Could not open this thread')
    return false
  }
}

export async function branchThread(row) {
  const profile = agentOf(row)
  let made
  try {
    made = await ask(profile, 'session.branch_stored', { parent_session_id: row.id, cols: 96, source: 'desktop' })
  } catch (e) {
    host.notifyError(e, 'Could not branch this thread')
    return
  }
  // The branch exists from here on: say so, or a second try makes a second one.
  await openThread(profile, made.stored_session_id || made.session_id, undefined, 'The branch was created but could not be opened. Open it from the list')
}

/** Pages back by recent activity. Scheduled runs and threads already listed fill pages too. */
async function recentThreads(profile) {
  const found = []
  let cursor
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await host.request('session.list', { profile, scope: 'stored', picker: true, limit: PER_PAGE, ...(cursor ? { cursor } : {}) })
    found.push(...page.sessions)
    cursor = page.next_cursor
    if (!cursor) break
  }
  return found
}

/**
 * Threads the main list cut off. `session.list` leaves out hidden chats, and has two halves: what is
 * live now, and the rest by recent activity. Each is asked for only when something can be missing.
 */
export async function findUnlisted(profile, rows, liveRows) {
  const [live, stored] = await Promise.all([
    unlisted(rows, liveRows).length
      ? host.request('session.list', { profile, scope: 'live', picker: true, limit: PER_PAGE }).then(page => page.sessions)
      : [],
    rows.length >= PER_AGENT ? recentThreads(profile) : []
  ])
  return unlisted(rows, [...live, ...stored])
    .map(s => ({ ...s, profile, last_active: s.last_active_at || s.started_at || 0 }))
}

/**
 * Always a tab of its own. `host.newChat` would replace the main chat, so the
 * thread is created first and then opened, as Hermes' own new-tab button does.
 */
async function newThread(profile) {
  const route = await routeTo(profile)
  // Hermes drops an unsaved thread when its agent's connection closes, so hold that open until the tab has it.
  const release = await host.retainProfile?.(route || profile, { spawnPriority: 'foreground' })
  try {
    const made = await ask(profile, 'session.create', { cols: 96, source: 'desktop' })
    try {
      await host.openSession(made.stored_session_id, { profile, intent: 'tab', ...(route ? { route } : {}) })
      // The message box appears a moment after the tab does.
      setTimeout(() => host.composer?.focus?.(made.stored_session_id), 300)
    } catch (e) {
      void ask(profile, 'session.close', { session_id: made.session_id }).catch(() => {})
      throw e
    }
  } finally {
    if (release) setTimeout(release, 10000)
  }
}

/**
 * Hermes answers live status for one agent per call, so each agent is asked by
 * name: when Hermes says it changed, every few seconds while it is busy, and
 * in a full sweep. Nothing is read while the window is hidden.
 */
function useThreads() {
  const gateway = useValue(host.state.gateway)
  const connection = useValue(host.state.connectionId)
  const [data, setData] = useState(NO_THREADS)
  const reread = useRef(() => {})

  useEffect(() => {
    if (gateway !== 'open') return undefined
    let stopped = false
    let names = []
    let liveBy = {}
    const liveRows = {}
    const listed = {}
    const update = patch => !stopped && setData(prev => ({ ...prev, ...patch(prev) }))
    const visible = () => document.visibilityState === 'visible'

    // Another connection has other agents: never show one machine's threads as another's.
    setData(prev => (prev.connection === connection ? prev : { ...NO_THREADS, connection }))

    const readLive = async wanted => {
      const results = await Promise.allSettled(wanted.map(profile => host.request('session.active_list', { profile })))
      if (stopped) return
      const failed = []
      const moved = []
      const next = { ...liveBy }
      results.forEach((result, i) => {
        const name = wanted[i]
        if (result.status === 'rejected') return failed.push(name)
        liveRows[name] = result.value.sessions
        const fresh = Object.fromEntries(result.value.sessions.map(s => [s.session_key, s.status]))
        if (JSON.stringify(fresh) !== JSON.stringify(liveBy[name] || {})) moved.push(name)
        next[name] = fresh
      })
      liveBy = next
      // Unknown is not "finished", so a failed read is said out loud.
      update(prev => ({
        live: moved.length ? Object.assign({}, ...Object.values(next)) : prev.live,
        liveFailed: [...prev.liveFailed.filter(name => !wanted.includes(name)), ...failed]
      }))
      return moved
    }

    const readList = async wanted => {
      const results = await Promise.allSettled(
        wanted.map(profile => host.listPersistedSessions(null, { profile, limit: PER_AGENT }))
      )
      const ok = {}
      const failed = []
      results.forEach((result, i) => {
        if (result.status === 'rejected' || result.value.errors?.length) failed.push(wanted[i])
        else ok[wanted[i]] = listed[wanted[i]] = result.value.sessions
      })
      // A failed read keeps that agent's last good rows instead of dropping them.
      update(prev => ({
        loaded: true,
        byAgent: { ...prev.byAgent, ...ok },
        listFailed: [...prev.listFailed.filter(name => !wanted.includes(name)), ...failed]
      }))
    }

    const readExtra = async wanted => {
      const ready = wanted.filter(name => listed[name] && liveRows[name])
      const results = await Promise.allSettled(ready.map(name => findUnlisted(name, listed[name], liveRows[name])))
      const found = {}
      const failed = []
      results.forEach((result, i) => {
        if (result.status === 'rejected') failed.push(ready[i])
        else found[ready[i]] = result.value
      })
      update(prev => ({ extra: { ...prev.extra, ...found }, listFailed: [...new Set([...prev.listFailed, ...failed])] }))
    }

    // One pass at a time; whatever arrives meanwhile waits for the next pass.
    const pending = new Set()
    let running = false
    const read = async wanted => {
      wanted.forEach(name => pending.add(name))
      if (running) return
      running = true
      while (pending.size && !stopped) {
        const batch = [...pending]
        pending.clear()
        await Promise.all([readLive(batch), readList(batch)])
        if (!stopped) await readExtra(batch)
      }
      running = false
    }

    const sweep = async () => {
      if (!visible()) return
      try {
        const { profiles } = await host.profiles.list()
        if (stopped) return
        names = profiles.map(p => p.name)
        liveBy = Object.fromEntries(Object.entries(liveBy).filter(([name]) => names.includes(name)))
        update(prev => ({
          error: '',
          agents: profiles.map(p => ({ id: p.name, name: p.bot_title || p.display_name || (p.name === 'default' ? 'Hermes' : p.name) })),
          byAgent: Object.fromEntries(Object.entries(prev.byAgent).filter(([name]) => names.includes(name))),
          extra: Object.fromEntries(Object.entries(prev.extra).filter(([name]) => names.includes(name)))
        }))
        await read(names)
      } catch (e) {
        update(() => ({ loaded: true, error: `Could not load threads. ${e?.message || ''}`.trim() }))
      }
    }
    const pulse = async () => {
      const wanted = busyAgents(liveBy)
      if (!visible() || !wanted.length || running) return
      const moved = await readLive(wanted)
      if (moved?.length) void read(moved) // it finished or asked: its row changed too
    }

    reread.current = name => void read([name])
    void sweep()
    const fast = setInterval(pulse, LIVE_MS)
    const slow = setInterval(sweep, LIST_MS)
    const off = host.onEvent('sessions.changed', event => {
      const changed = event.payload?.profiles
      if (visible()) void read(Array.isArray(changed) ? names.filter(name => changed.includes(name)) : names)
    })
    document.addEventListener('visibilitychange', sweep)
    return () => {
      stopped = true
      clearInterval(fast)
      clearInterval(slow)
      off()
      document.removeEventListener('visibilitychange', sweep)
    }
  }, [gateway, connection])

  return { ...data, gateway, reread }
}

/* ---------- view ---------- */

const CSS = `
.thp{display:flex;flex-direction:column;height:100%;min-width:0;font-size:13px;color:var(--ui-text-primary);background:var(--ui-sidebar-surface-background)}
.thp button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;text-align:left}
.thp button:focus-visible{outline:2px solid var(--ui-accent);outline-offset:-2px;border-radius:6px}
.thp-head{display:flex;align-items:center;gap:4px;padding:10px 8px 6px 6px}
.thp .thp-scope{display:flex;align-items:center;gap:4px;min-width:0;height:28px;padding:0 6px;border-radius:6px;font-weight:600}
.thp .thp-scope:hover{background:var(--chrome-action-hover)}
.thp-scope span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.thp-gap{flex:1}
.thp .thp-ib{display:inline-grid;place-items:center;width:28px;height:28px;border-radius:6px;color:var(--ui-text-secondary);flex:none}
.thp .thp-ib:hover{background:var(--chrome-action-hover);color:var(--ui-text-primary)}
.thp-search{margin:0 12px 6px;padding:0 6px;border:1px solid var(--ui-stroke-secondary);border-radius:8px}
.thp-search:focus-within{border-color:var(--ui-accent)}
.thp-search input::placeholder{color:var(--ui-text-secondary)}
.thp-scroll{flex:1;min-height:0;overflow-y:auto;scrollbar-width:thin;padding:0 6px 12px}
.thp h3{display:flex;align-items:center;gap:6px;margin:0;padding:12px 6px 4px;font-size:12px;font-weight:500;color:var(--ui-text-tertiary)}
.thp h3 .thp-end{margin-left:auto}
.thp h3 button:hover{color:var(--ui-text-primary)}
.thp-agent{display:flex;align-items:center;gap:8px;padding:6px 6px 2px;font-weight:600}
.thp-agent span:last-child{font-weight:400;color:var(--ui-text-tertiary)}
.thp .thp-group .thp-hit{padding-left:32px}
.thp-shelf{display:flex;align-items:center;gap:6px}
.thp-row{position:relative;display:flex;align-items:center;border-radius:8px}
.thp-row:hover,.thp-row:focus-within,.thp-row[data-state=open]{background:var(--ui-row-hover-background)}
.thp-row[data-current=true]{background:var(--ui-row-active-background)}
.thp .thp-hit{flex:1;min-width:0;display:flex;align-items:center;gap:8px;padding:6px}
.thp-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ui-text-secondary)}
.thp-row[data-unread=true] .thp-title,.thp-row[data-place=needs] .thp-title{font-weight:600;color:var(--ui-text-primary)}
.thp-time{flex:none;min-width:26px;text-align:right;font-size:12px;color:var(--ui-text-tertiary);font-variant-numeric:tabular-nums}
.thp-acts{display:none;flex:none;padding-right:4px}
.thp-row:hover .thp-acts,.thp-row:focus-within .thp-acts,.thp-row[data-state=open] .thp-acts,.thp-acts:has([data-state=open]){display:flex}
.thp-row:hover .thp-time,.thp-row:focus-within .thp-time,.thp-row[data-state=open] .thp-time{display:none}
.thp-note{margin:0;padding:8px 12px;color:var(--ui-text-secondary)}
.thp .thp-more{padding:6px;color:var(--ui-text-tertiary)}
.thp .thp-more:hover{color:var(--ui-text-primary)}
.thp-undo{display:flex;align-items:center;gap:8px;padding:8px 12px;border-top:1px solid var(--ui-stroke-tertiary)}
.thp-undo span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.thp-undo button{font-weight:600}
.thp-tip{display:flex;flex-direction:column;gap:2px;max-width:280px}
`

const icon = name => h(Codicon, { name, size: '1rem' })

// Hermes keeps each connected machine's agent pictures apart; without the machine it draws a stand-in.
const Face = ({ agent, size }) => h(AgentOrb, { profile: agent, connectionId: useValue(host.state.connectionId), size })

function IconButton({ label, name, ...props }) {
  return h(Tip, { label }, h('button', { type: 'button', className: 'thp-ib', 'aria-label': label, ...props }, icon(name)))
}

function Menu({ label, name, items, trigger, align = 'end' }) {
  return h(
    DropdownMenu,
    null,
    h(
      DropdownMenuTrigger,
      { asChild: true },
      trigger || h('button', { type: 'button', className: 'thp-ib', 'aria-label': label, title: label }, icon(name))
    ),
    h(
      DropdownMenuContent,
      { align, 'aria-label': label },
      items.map(item =>
        h(
          DropdownMenuItem,
          { key: item.key || item.label, disabled: item.disabled, onSelect: item.run },
          item.agent && h(Face, { agent: item.agent, size: 18 }),
          item.label
        )
      )
    )
  )
}

const PLACE_LABEL = { needs: 'Needs you', working: 'Working', done: 'Finished', snoozed: 'Snoozed', settled: 'Settled' }

function ThreadMenu({ row, place, act }) {
  const item = (label, name, run, props) =>
    h(ContextMenuItem, { key: label, onSelect: () => run(row), ...props }, h(Codicon, { name, size: '0.875rem' }), label)
  const line = key => h(ContextMenuSeparator, { key })
  return h(
    ContextMenuContent,
    { 'aria-label': 'Thread actions' },
    item('Open in new tab', 'empty-window', r => act.open(r, 'tab')),
    item('New window', 'link-external', r => act.open(r, 'window')),
    line('a'),
    place === 'done' && item('Settle', 'check', act.settle),
    place === 'done' &&
      h(
        ContextMenuSub,
        { key: 'snooze' },
        h(ContextMenuSubTrigger, null, h(Codicon, { name: 'clock', size: '0.875rem' }), 'Snooze'),
        h(ContextMenuSubContent, null, snoozeOptions(Date.now()).map(o => item(o.label, 'clock', r => act.snooze(r, o))))
      ),
    (place === 'settled' || place === 'snoozed') && item('Move back to Finished', 'discard', act.back),
    place !== 'needs' && place !== 'working' && line('b'),
    item('Branch', 'repo-forked', act.branch),
    item('Copy ID', 'copy', act.copyId)
  )
}

// The "..." button opens the row's right-click menu, just below the button, so there is only one menu to maintain.
function openRowMenu(e) {
  const { left, bottom } = e.currentTarget.getBoundingClientRect()
  e.currentTarget.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: left, clientY: bottom + 2 }))
}

function Row({ row, place, name, unread, current, now, grouped, act }) {
  const [tip, setTip] = useState(null) // px from the row's button to just past the panel's edge
  const timer = useRef(0)
  const hit = useRef(null)
  const menuOpen = useRef(false)
  const show = delay => {
    clearTimeout(timer.current)
    if (menuOpen.current) return
    timer.current = setTimeout(() => {
      const edge = hit.current?.closest('.thp')?.getBoundingClientRect().right
      if (edge) setTip(edge - hit.current.getBoundingClientRect().right + 4)
    }, delay)
  }
  const hide = () => {
    clearTimeout(timer.current)
    setTip(null)
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  const title = titleOf(row)
  const parked = place === 'settled' || place === 'snoozed'

  const line = h(
    'div',
    {
      className: 'thp-row',
      'data-place': place,
      'data-unread': unread,
      'data-current': current,
      'data-key': keyOf(row),
      onPointerEnter: () => show(350),
      onPointerLeave: hide,
      onBlur: hide,
      onKeyDown: e => {
        // Menus opened from this row are its children in React: their keys are not for the row.
        if (!e.currentTarget.contains(e.target)) return
        if (e.key.toLowerCase() !== 'e' || e.metaKey || e.ctrlKey || e.altKey) return
        if (place === 'done') act.settle(row)
        else if (parked) act.back(row)
      }
    },
    h(
      Tip,
      {
        open: tip !== null,
        sideOffset: tip ?? 0,
        onOpenChange: () => {},
        placement: 'row',
        label: h('span', { className: 'thp-tip' }, h('strong', null, name), h('span', null, title))
      },
      h(
        'button',
        {
          ref: hit,
          type: 'button',
          className: 'thp-hit',
          'aria-label': `${name}: ${title}. ${PLACE_LABEL[place]}${unread ? ', unread' : ''}`,
          'aria-current': current || undefined,
          onFocus: e => e.currentTarget.matches(':focus-visible') && show(0),
          onClick: () => {
            hide()
            act.open(row)
          }
        },
        !grouped && h('span', { style: { display: 'flex' }, onPointerEnter: () => show(0) }, h(Face, { agent: agentOf(row), size: 22 })),
        h('span', { className: 'thp-title' }, title),
        h(SessionStatusDot, {
          storedSessionId: row.id,
          session: row,
          remoteStatus: place === 'needs' ? 'needs-input' : place === 'working' ? 'working' : undefined
        }),
        h('span', { className: 'thp-time' }, ago(row.last_active, now))
      )
    ),
    h(
      'span',
      { className: 'thp-acts', onPointerEnter: hide },
      parked && h(IconButton, { label: 'Move back to Finished', name: 'discard', onClick: () => act.back(row) }),
      place === 'done' &&
        h(Menu, {
          label: 'Snooze',
          name: 'clock',
          items: snoozeOptions(Date.now()).map(o => ({ label: o.label, run: () => act.snooze(row, o) }))
        }),
      place === 'done' && h(IconButton, { label: 'Settle (E)', name: 'check', onClick: () => act.settle(row) }),
      h(IconButton, { label: 'More', name: 'ellipsis', onClick: openRowMenu })
    )
  )
  return h(
    ContextMenu,
    {
      onOpenChange: open => {
        menuOpen.current = open
        hide()
      }
    },
    h(ContextMenuTrigger, { asChild: true }, line),
    h(ThreadMenu, { row, place, act })
  )
}

function ThreadsPane({ storage }) {
  const { agents, byAgent, extra, live, loaded, error, listFailed, liveFailed, gateway, reread } = useThreads()
  const focused = useValue(host.state.focusedStoredSessionId)
  const [marks, setMarks] = useState(() => storage.get('marks', {}))
  const [agent, setAgent] = useState(() => storage.get('agent', 'all'))
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState({})
  const [shown, setShown] = useState({})
  const [undo, setUndo] = useState(null)
  const [read, setRead] = useState({}) // key -> last_active seen here, until the server's own flag catches up
  const [now, setNow] = useState(nowS)

  useEffect(() => {
    // Another Hermes window may have changed the marks.
    const refresh = () => {
      setNow(nowS())
      setMarks(storage.get('marks', {}))
    }
    const t = setInterval(refresh, 30000)
    window.addEventListener('focus', refresh)
    return () => {
      clearInterval(t)
      window.removeEventListener('focus', refresh)
    }
  }, [storage])
  useEffect(() => {
    if (!undo) return undefined
    const t = setTimeout(setUndo, 8000, null)
    return () => clearTimeout(t)
  }, [undo])

  const names = useMemo(() => Object.fromEntries(agents.map(a => [a.id, a.name])), [agents])
  const nameOf = useCallback(id => names[id] || id, [names])
  const rows = useMemo(() => [...Object.values(byAgent), ...Object.values(extra)].flat(), [byAgent, extra])
  // An agent that was deleted must not leave the list filtered to nothing.
  const scope = agent === 'all' || !loaded || names[agent] ? agent : 'all'
  const groups = useMemo(
    () => groupThreads(rows, { live, marks, now, agent: scope, query, nameOf }),
    [rows, live, marks, now, scope, query, nameOf]
  )
  const isCurrent = row => Boolean(focused) && (row.id === focused || (row._lineage_ids || []).includes(focused))
  const readHere = row => isRead(row, read[keyOf(row)] ?? -1)
  const isUnread = row => !isCurrent(row) && Boolean(row.unread) && !readHere(row)

  // Always from what is stored now, so two windows do not erase each other's marks.
  const change = (changes, text) => {
    const stored = storage.get('marks', {})
    const next = changeMarks(stored, changes)
    storage.set('marks', next)
    setMarks(next)
    setUndo(text ? { text, changes: changes.map(([key, mark]) => [key, stored[key], mark]) } : null)
  }
  const mark = (list, until, text) =>
    list.length && change(markChanges(list, until ? { until } : {}), text)
  const runUndo = () => undo && change(undo.changes)
  const back = row => change(markChanges([row], { open: true }), 'Moved back to Finished')
  const settleMany = list => mark(list, 0, `Settled ${list.length} ${list.length === 1 ? 'thread' : 'threads'}`)
  const openRow = async (row, intent) => {
    if (await openThread(agentOf(row), row.id, intent)) setRead(prev => ({ ...prev, [keyOf(row)]: row.last_active || 0 }))
  }
  const act = {
    open: openRow,
    settle: row => mark([row], 0, 'Settled'),
    snooze: (row, o) => mark([row], o.until, `Snoozed: ${o.label}`),
    back,
    branch: row => branchThread(row).finally(() => reread.current(agentOf(row))),
    copyId: row => writeClipboardText(row.id).catch(e => host.notifyError(e, 'Could not copy the ID'))
  }
  const startWith = id => newThread(id).catch(e => host.notifyError(e, `Could not start a thread with ${nameOf(id)}`))

  const readDone = groups.done.filter(row => readHere(row) && !isCurrent(row))
  const oldDone = readDone.filter(row => (row.last_active || 0) < now - 7 * DAY)

  const line = (row, place, grouped) =>
    h(Row, { key: keyOf(row), row, place, grouped, now, act, name: nameOf(agentOf(row)), unread: isUnread(row), current: isCurrent(row) })
  const list = place => {
    const all = groups[place]
    const limit = shown[place] || PAGE
    return [
      ...all.slice(0, limit).map(row => line(row, place)),
      all.length > limit &&
        h(
          'button',
          { key: 'more', type: 'button', className: 'thp-more', onClick: () => setShown({ ...shown, [place]: limit + PAGE }) },
          `Show more (${all.length - limit})`
        )
    ]
  }
  const working = byAgentName(groups.working, nameOf)
  const workingSection =
    working.length > 0 &&
    h(
      'section',
      { key: 'working', 'aria-label': PLACE_LABEL.working },
      h(
        'h3',
        null,
        PLACE_LABEL.working,
        h('span', null, groups.working.length),
        h('span', { className: 'thp-end' }, `${working.length} ${working.length === 1 ? 'agent' : 'agents'} active`)
      ),
      working.map(g =>
        h(
          'div',
          { key: g.agent, className: 'thp-group', role: 'group', 'aria-label': g.name },
          h('div', { className: 'thp-agent' }, h(Face, { agent: g.agent, size: 18 }), h('span', null, g.name), h('span', null, g.rows.length)),
          g.rows.map(row => line(row, 'working', true))
        )
      )
    )
  const section = place =>
    groups[place].length > 0 &&
    h('section', { key: place, 'aria-label': PLACE_LABEL[place] }, h('h3', null, PLACE_LABEL[place], h('span', null, groups[place].length)), list(place))
  const shelf = place => {
    // A search has to be able to find what was put away.
    const isOpen = Boolean(open[place] || query.trim())
    return (
      groups[place].length > 0 &&
      h(
        'section',
        { key: place, 'aria-label': PLACE_LABEL[place] },
        h(
          'h3',
          null,
          h(
            'button',
            { type: 'button', className: 'thp-shelf', 'aria-expanded': isOpen, onClick: () => setOpen({ ...open, [place]: !open[place] }) },
            icon(isOpen ? 'chevron-down' : 'chevron-right'),
            PLACE_LABEL[place],
            h('span', null, groups[place].length)
          )
        ),
        isOpen && list(place)
      )
    )
  }

  const total = Object.values(groups).reduce((n, g) => n + g.length, 0)
  const activeCount = groups.needs.length + groups.working.length + groups.done.length
  const empty = !loaded
    ? gateway === 'open'
      ? 'Loading threads…'
      : 'Waiting for Hermes to connect…'
    : query.trim() && !total
      ? 'No threads match this search.'
      : !activeCount && !query.trim() && !error && !listFailed.length
        ? 'All caught up.'
        : ''

  return h(
    'div',
    {
      className: 'thp',
      onKeyDown: e => {
        if (e.key.toLowerCase() === 'z' && !e.metaKey && !e.ctrlKey && !e.altKey && e.currentTarget.contains(e.target) && !e.target.matches('input')) runUndo()
      }
    },
    h('style', null, CSS),
    h(
      'div',
      { className: 'thp-head' },
      h(Menu, {
        label: 'Show threads from',
        align: 'start',
        trigger: h(
          'button',
          { type: 'button', className: 'thp-scope' },
          h('span', null, scope === 'all' ? 'All agents' : nameOf(scope)),
          icon('chevron-down')
        ),
        items: [{ id: 'all', name: 'All agents' }, ...agents].map(a => ({
          key: a.id,
          label: a.name,
          agent: a.id === 'all' ? '' : a.id,
          run: () => {
            storage.set('agent', a.id)
            setAgent(a.id)
            setShown({})
          }
        }))
      }),
      h('span', { className: 'thp-gap' }),
      h(Menu, {
        label: 'Tidy up',
        name: 'checklist',
        items: [
          { label: `Settle read (${readDone.length})`, disabled: !readDone.length, run: () => settleMany(readDone) },
          { label: `Settle read, older than 7 days (${oldDone.length})`, disabled: !oldDone.length, run: () => settleMany(oldDone) }
        ]
      }),
      h(Menu, {
        label: 'New thread',
        name: 'add',
        items: agents.map(a => ({ key: a.id, label: a.name, agent: a.id, run: () => startWith(a.id) }))
      })
    ),
    h('div', { className: 'thp-search' }, h(SearchField, { placeholder: 'Search threads', value: query, onChange: setQuery })),
    h(
      'div',
      { className: 'thp-scroll' },
      loaded &&
        gateway !== 'open' &&
        h('p', { className: 'thp-note', role: 'status' }, 'Hermes is not connected. This list may be out of date.'),
      error && h('p', { className: 'thp-note', role: 'alert' }, error),
      listFailed.length > 0 &&
        h('p', { className: 'thp-note', role: 'alert' }, `Could not load threads for ${listFailed.map(nameOf).join(', ')}. Retrying.`),
      liveFailed.length > 0 &&
        h('p', { className: 'thp-note', role: 'status' }, `Working status may be out of date for ${liveFailed.map(nameOf).join(', ')}. Retrying.`),
      empty && h('p', { className: 'thp-note' }, empty),
      section('needs'),
      workingSection,
      section('done'),
      shelf('snoozed'),
      shelf('settled')
    ),
    undo && h('div', { className: 'thp-undo', role: 'status' }, h('span', null, undo.text), h('button', { type: 'button', onClick: runUndo }, 'Undo'))
  )
}

export default {
  id: ID,
  name: 'Agent Threads',
  register(ctx) {
    ctx.register({
      id: 'pane',
      area: 'panes',
      title: 'Threads',
      data: {
        placement: 'left',
        dock: { pane: 'sessions', pos: 'center' },
        width: '300px',
        minWidth: '240px',
        collapsible: true
      },
      render: () => h(ThreadsPane, { storage: ctx.storage })
    })

    // Hermes hides this column's tabs while Chats is in front, so the tab needs other ways in.
    const pane = `${ID}:pane`
    const toggle = () => host.revealPane(host.paneVisibility(pane).get() ? 'sessions' : pane)
    ctx.register({
      id: 'open',
      area: PALETTE_AREA,
      data: { id: `${ID}.open`, label: 'Show Threads', keywords: ['threads', 'agents', 'chats'], run: () => host.revealPane(pane) }
    })
    ctx.register({
      id: 'toggle',
      area: KEYBINDS_AREA,
      data: { id: `${ID}.toggle`, label: 'Toggle Threads', category: 'navigation', defaults: ['mod+shift+y'], run: toggle }
    })
    // Once, so switching the plugin on shows something.
    if (!ctx.storage.get('introduced', false)) {
      ctx.storage.set('introduced', true)
      ctx.setTimeout(() => host.revealPane(pane), 0)
    }
  }
}
