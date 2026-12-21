import MarkdownIt from './vendor/markdown.mjs'
import { renderToString } from './vendor/katex.mjs'

export const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
}).disable(['image'])

const delimiters = new Map([
  ['$$', '$$'],
  ['\\[', '\\]'],
  ['\\(', '\\)'],
  ['$', '$'],
])

// Read TeX before Markdown consumes backslashes or interprets subscripts.
md.inline.ruler.before('escape', 'math', (state, silent) => {
  const { src, pos, posMax } = state
  if (src[pos] !== '$' && src[pos] !== '\\') return false
  const pair = src.slice(pos, pos + 2)
  const open = delimiters.has(pair) ? pair : src[pos]
  const close = delimiters.get(open)
  if (!close) return false
  const start = pos + open.length
  const display = open === '$$' || open === '\\['
  if (open === '$' && (src[pos - 1] === '$' || /\s/.test(src[start]))) return false
  for (let i = start; i < posMax && i - start <= 8192; i++) {
    if (!display && src[i] === '\n') return false
    if (src.startsWith(close, i) && i + close.length <= posMax) {
      // Leave currency ranges such as "$10 to $20" alone.
      if (open === '$' && (/\s/.test(src[i - 1]) || /[\d$]/.test(src[i + 1]))) return false
      const content = src.slice(start, i).trim()
      if (!content) return false
      if (!silent) {
        const token = state.push('math', 'math', 0)
        token.content = content
        token.markup = open
        token.block = display
      }
      state.pos = i + close.length
      return true
    }
    if (src[i] === '\\') i++
  }
  return false
})

md.renderer.rules.math = (tokens, index) => {
  const { content, markup, block } = tokens[index]
  // Some model responses end a single \left( group with a bare \right.
  const tex = /\\right$/.test(content) && /\\left\s*\(/.test(content) &&
    content.match(/\\left\b/g).length === 1 ? content + ')' : content
  try {
    // Native MathML needs neither remote fonts nor inline CSS permissions.
    const html = renderToString(tex, {
      output: 'mathml', displayMode: block, trust: false, strict: 'ignore',
      throwOnError: true, maxExpand: 500, maxSize: 20,
    })
    return block ? '<span class="math-display">' + html + '</span>' : html
  } catch {
    return md.utils.escapeHtml(markup + content + delimiters.get(markup))
  }
}
