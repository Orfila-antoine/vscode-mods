// Agent Mods canvas: Backstage as a canvas of the Agents window (and of the Chat view), for
// sessions on the Copilot harness. Installed by the Agent Mods VS Code extension into
// $COPILOT_HOME/extensions/agent-mods/. The UI and all the logic stay in VS Code: this extension
// finds the VS Code window that follows this session through the bridge files VS Code writes
// next to it, hands its loopback URL to the host, and sends a prompt into the session when you
// click a suggestion or Send. stdout carries JSON-RPC: never console.log.

import { createServer } from 'node:http'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CanvasError, createCanvas, joinSession } from '@microsoft/copilot-sdk/extension'

const HERE = dirname(fileURLToPath(import.meta.url))
const BRIDGES = join(HERE, 'bridges')
const FRESH_MS = 30_000
const RETRY_MS = 3_000

/** The VS Code windows running Agent Mods, best match for this session first. */
async function bridges(sessionId) {
  let names = []
  try {
    names = (await readdir(BRIDGES)).filter(name => name.endsWith('.json'))
  } catch {
    return []
  }
  const found = []
  for (const name of names) {
    try {
      const bridge = JSON.parse(await readFile(join(BRIDGES, name), 'utf8'))
      if (typeof bridge.url === 'string' && typeof bridge.token === 'string' && Date.now() - bridge.updatedAt < FRESH_MS) found.push(bridge)
    } catch {
      // Being written: the next open reads it.
    }
  }
  const rank = bridge => (bridge.followedSession === sessionId ? 2 : 0) + (bridge.isAgentsWindow ? 1 : 0)
  return found.sort((a, b) => rank(b) - rank(a) || b.updatedAt - a.updatedAt)
}

const instances = new Map() // instanceId -> { bridge, abort, fallback }

/** Holds the control stream through which VS Code asks this session to send a prompt. */
function control(instanceId, bridge) {
  const abort = new AbortController()
  const run = async () => {
    while (!abort.signal.aborted) {
      try {
        const response = await fetch(`${bridge.url}/control?t=${encodeURIComponent(bridge.token)}&session=${encodeURIComponent(session.sessionId)}`, { signal: abort.signal })
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let end
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const frame = buffer.slice(0, end)
            buffer = buffer.slice(end + 2)
            const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n')
            if (!data) continue
            const message = JSON.parse(data)
            if (message.type === 'send' && typeof message.prompt === 'string' && message.prompt.trim()) await session.send({ prompt: message.prompt })
          }
        }
      } catch (error) {
        if (abort.signal.aborted) return
        await session.log(`Agent Mods: lost VS Code (${error?.message ?? error}), retrying`, { level: 'warning', ephemeral: true })
      }
      await new Promise(resolve => setTimeout(resolve, RETRY_MS))
    }
  }
  void run()
  return abort
}

/** A page explaining what is missing, when no VS Code window runs Agent Mods. */
async function fallback() {
  const html = `<!DOCTYPE html><meta charset="utf-8"><title>Agent Mods</title>
<body style="font-family:var(--font-sans,sans-serif);color:var(--text-color-default,#ccc);background:var(--background-color-default,#1e1e1e);padding:16px">
<h3>Agent Mods is not running</h3>
<p>Backstage lives in the Agent Mods extension for VS Code. Enable it in this window (Customizations › Extensions), then reopen this canvas.</p></body>`
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    response.end(html)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { server, url: `http://127.0.0.1:${server.address().port}/` }
}

const session = await joinSession({
  canvases: {
    definitions: [
      createCanvas({
        id: 'backstage',
        displayName: 'Agent Mods Backstage',
        description:
          'Agent Mods for this session: prompt rewrites, three suggested next prompts, a read-only Verify scout and the time left in the turn. Open it when the user asks for Backstage or Agent Mods.',
        actions: [
          {
            name: 'next_prompts',
            description: 'The next prompts Backstage currently suggests to the user for this session.',
            handler: async ctx => {
              const entry = instances.get(ctx.instanceId)
              if (!entry?.bridge) throw new CanvasError('not_connected', 'Agent Mods is not running in VS Code')
              const response = await fetch(`${entry.bridge.url}/api/suggestions?t=${encodeURIComponent(entry.bridge.token)}`)
              return await response.json()
            },
          },
        ],
        open: async ctx => {
          const existing = instances.get(ctx.instanceId)
          if (existing?.bridge) return { title: 'Backstage', url: `${existing.bridge.url}/?t=${encodeURIComponent(existing.bridge.token)}` }
          const [bridge] = await bridges(ctx.sessionId)
          if (!bridge) {
            const entry = existing?.fallback ?? (await fallback())
            instances.set(ctx.instanceId, { fallback: entry })
            return { title: 'Backstage', status: 'VS Code not found', url: entry.url }
          }
          instances.set(ctx.instanceId, { bridge, abort: control(ctx.instanceId, bridge) })
          return { title: 'Backstage', url: `${bridge.url}/?t=${encodeURIComponent(bridge.token)}` }
        },
        onClose: async ctx => {
          const entry = instances.get(ctx.instanceId)
          instances.delete(ctx.instanceId)
          entry?.abort?.abort()
          if (entry?.fallback) entry.fallback.server.close()
        },
      }),
    ],
  },
})
