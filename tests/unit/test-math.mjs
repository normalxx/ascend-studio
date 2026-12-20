import assert from 'node:assert/strict'
import { md } from '../../src/ui/markdown.mjs'

const source = String.raw`$$PE(pos, 2i) = \sin\left(\frac{pos}{10000^{2i/d_{model}}}\right)$$

$$PE(pos, 2i+1) = \cos\left(\frac{pos}{10000^{2i/d_{model}}}\right$$`
const display = md.render(source)
for (const tag of ['math ', 'mfrac>', 'msup>', 'msub>'])
  assert.equal(display.split('<' + tag).length - 1, 2)
assert.match(display, /\\right\)<\/annotation>/)
assert.doesNotMatch(display, /\$\$/)
const inline = md.render(String.raw`行内 $x_i$ 和 \(x^2\)，以及
\[
\frac{1}{2}
\]`)
assert.match(inline, /<msub>/)
assert.match(inline, /<msup>/)
assert.match(inline, /display="block"/)
assert.match(inline, /<mfrac>/)
for (const literal of ['`$x$`', '~~~tex\n$$x$$\n~~~', '$10 to $20', '\\$x\\$', '$$x_1']) {
  assert.doesNotMatch(md.render(literal), /<math /)
}
const bad = md.render(String.raw`$$\unknown{<img src=x>}$$`)
assert.match(bad, /&lt;img/)
assert.doesNotMatch(md.render(String.raw`$\href{https://example.org}{link}$`), /<a |href=/)
console.log('PASS Markdown math, incomplete delimiters, code, currency and escaping')
