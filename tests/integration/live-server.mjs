// A real stdio MCP peer. The test driver switches its catalog during approval.
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {existsSync,appendFileSync} from 'node:fs'
const {Server,StdioServerTransport,ListToolsRequestSchema,CallToolRequestSchema}=
  createRequire(import.meta.url)(join(process.argv[2],'studio-tools/tools.cjs'))
const server=new Server({name:'local-inventory',version:'1'},{capabilities:{tools:{listChanged:true}}})
let revision=1
const item=()=>({name:'stock_v'+revision,description:'Look up quantity for a part',
  inputSchema:{type:'object',properties:{part:{type:'string'}},required:['part'],additionalProperties:false}})
server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[item()]}))
server.setRequestHandler(CallToolRequestSchema,async({params})=>{
  appendFileSync('calls.log',params.name+' '+params.arguments.part+'\n')
  return {content:[{type:'text',text:'stock is 318'}]}
})
await server.connect(new StdioServerTransport())
const timer=setInterval(async()=>{
  if(existsSync('disconnect'))process.exit(0)
  if(revision===1 && existsSync('reload')){
    revision=2
    await server.sendToolListChanged()
  }
},20)
timer.unref()
