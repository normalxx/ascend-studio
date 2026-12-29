// Keep names from external servers verbatim. Only native checks carry a
// stage set by the harness. Do not infer a test result from a tool name.
export function toolLabel(tool,english) {
  if(!tool||tool.name!=='run_tests')return tool?.name
  const names={
    before:['复现问题','Check original'],
    candidate:['验证候选修改','Check proposed change'],
    saved:['复测已保存的文件','Retest saved file'],
  }
  if(!Object.hasOwn(names,tool.stage))return tool.name
  const title=names[tool.stage][english?1:0]
  const {passed,total}=tool.checks??{}
  if(!Number.isInteger(passed)||!Number.isInteger(total)||passed<0||
     total<1||total>64||passed>total)return title
  return title+' · '+passed+'/'+total+(english?' passed':' 通过')
}

export function failedChecks(tool) {
  return tool?.name==='run_tests' && tool.checks?.passed<tool.checks?.total
}
