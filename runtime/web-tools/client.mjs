import React from 'react'
import * as JSX from 'react/jsx-runtime'
import {createRoot} from 'react-dom/client'

export function load(name) {
  if(name==='react')return React
  if(name==='react/jsx-runtime')return JSX
  throw Error('Unknown preview module')
}

export function render(App) {
  createRoot(document.getElementById('root')).render(React.createElement(App))
}
