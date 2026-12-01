import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import * as vscode from 'vscode'

// Read-only tools for the Verify scout when it runs on a VS Code language model.
// Every path is confined to the workspace root.

const EXCLUDE = '{**/node_modules/**,**/.git/**,**/dist/**,**/build/**,**/out/**,**/bin/**,**/obj/**,**/.next/**,**/coverage/**}'
const MAX_FILE_BYTES = 1_000_000
const MAX_LINES = 400
const MAX_MATCHES = 60
const MAX_FILES = 3000

export const SCOUT_TOOLS: vscode.LanguageModelChatTool[] = [
  {
    name: 'read_file',
    description: 'Read a text file of the workspace, optionally a line range (1-based, inclusive). Returns numbered lines.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, startLine: { type: 'number' }, endLine: { type: 'number' } },
      required: ['path'],
    },
  },
  {
    name: 'grep',
    description: 'Search the workspace for a regular expression. Returns path:line: text, at most 60 matches.',
    inputSchema: {
      type: 'object',
      properties: { pattern: { type: 'string' }, glob: { type: 'string', description: 'Optional file glob, e.g. **/*.ts' } },
      required: ['pattern'],
    },
  },
  {
    name: 'glob',
    description: 'List workspace files matching a glob, e.g. src/**/*.cs. At most 200 paths.',
    inputSchema: { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'] },
  },
]

function inside(root: string, file: string): string | null {
  const resolved = path.resolve(root, file)
  const relative = path.relative(root, resolved)
  return relative.startsWith('..') || path.isAbsolute(relative) ? null : resolved
}

async function readText(file: string): Promise<string | null> {
  try {
    const stat = await fs.stat(file)
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null
    const text = await fs.readFile(file, 'utf8')
    return text.includes('\u0000') ? null : text
  } catch {
    return null
  }
}

async function files(root: string, glob: string, max: number) {
  const found = await vscode.workspace.findFiles(new vscode.RelativePattern(root, glob), EXCLUDE, max)
  return found.map(uri => uri.fsPath)
}

export async function runScoutTool(name: string, input: unknown, root: string): Promise<string> {
  const args = (input ?? {}) as Record<string, unknown>
  try {
    if (name === 'read_file') {
      const file = inside(root, String(args.path ?? ''))
      if (!file) return 'Refused: path outside the workspace.'
      const text = await readText(file)
      if (text === null) return 'Not a readable text file.'
      const lines = text.split('\n')
      const start = Math.max(1, Number(args.startLine) || 1)
      const end = Math.min(lines.length, Number(args.endLine) || start + MAX_LINES - 1, start + MAX_LINES - 1)
      return lines
        .slice(start - 1, end)
        .map((line, i) => `${start + i}: ${line}`)
        .join('\n')
    }
    if (name === 'grep') {
      let pattern: RegExp
      try {
        pattern = new RegExp(String(args.pattern ?? ''), 'i')
      } catch (error) {
        return `Invalid pattern: ${String(error)}`
      }
      const matches: string[] = []
      for (const file of await files(root, String(args.glob || '**/*'), MAX_FILES)) {
        const text = await readText(file)
        if (text === null) continue
        text.split('\n').forEach((line, i) => {
          if (matches.length < MAX_MATCHES && pattern.test(line)) matches.push(`${path.relative(root, file)}:${i + 1}: ${line.trim().slice(0, 200)}`)
        })
        if (matches.length >= MAX_MATCHES) break
      }
      return matches.length ? matches.join('\n') : 'No match.'
    }
    if (name === 'glob') {
      const found = await files(root, String(args.pattern ?? '**/*'), 200)
      return found.length ? found.map(file => path.relative(root, file)).join('\n') : 'No file.'
    }
    return `Unknown tool ${name}.`
  } catch (error) {
    return `Tool failed: ${String(error)}`
  }
}
