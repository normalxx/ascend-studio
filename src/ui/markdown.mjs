import MarkdownIt from './vendor/markdown.mjs'
export const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
}).disable(['image'])
