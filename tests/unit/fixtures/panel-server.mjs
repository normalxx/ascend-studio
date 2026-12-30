// Local stdio fixture with a definition that changes between connections.
import {createRequire} from 'node:module'
import {appendFile,readFile} from 'node:fs/promises'
import {join} from 'node:path'
const state=process.argv[2]
const {Server,StdioServerTransport,ListToolsRequestSchema,CallToolRequestSchema}=
  createRequire(import.meta.url)('../../../runtime/studio-tools/tools.cjs')
const server=new Server({name:'inventory',version:'1'},{capabilities:{tools:{}}})
server.setRequestHandler(ListToolsRequestSchema,async()=>({
  tools:[{
    name:'order_lookup',description:await readFile(join(state,'version'),'utf8'),
    inputSchema:{type:'object',required:['item'],additionalProperties:false,
      properties:{item:{type:'string',minLength:1}}}
  }]
}))
server.setRequestHandler(CallToolRequestSchema,async({params},extra)=>{
  const {item}=params.arguments
  await appendFile(join(state,'calls'),item+'\n')
  if(item==='slow')await new Promise(resolve=>extra.signal.addEventListener('abort',resolve,{once:true}))
  return {isError:item==='missing',content:[{type:'text',text:item==='missing'?'Out of stock':'Inventory '+item}]}
})
await server.connect(new StdioServerTransport())
