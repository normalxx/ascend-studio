import {textOnlyRequest,forbidsNetwork,forbidsWrites} from './intent.mjs'

// A browser screenshot can leave a local file. Keep examples, negative
// instructions and compound action plans out of this shortcut.
export function currentPageImage(q){
  if(typeof q!=='string'||q.length>1024||textOnlyRequest(q)||forbidsNetwork(q)||forbidsWrites(q)||
     /[\x60\n<>]|https?:|(?:不要|禁止|无需|不许|(?<!识|区|判|鉴|分)别|不能|只读|不用|不可|不必|不允许|示例|举例|教程|怎么用|怎么写|怎么做|是什么意|如何|为什么|是否|如果|脚本|代码|命令)|\b(?:don['’]t|never|without|avoid|example|tutorial|how to|how do|why|if|not|no|code|script|command|explain|translate)\b/i.test(q))return false
  if(/(?:点击|操作|提交|写入|编辑|修改|保存|发送|上传|下载|打开网址|执行|删除|运行)|\b(?:click|submit|send|upload|download|edit|navigate|save|modify|write|post|delete|remove|execute|run)\b/i.test(q))return false
  return /^(?:请|帮我|请帮我)?(?:对|给|看看|看下|看|截取|查看|识别|分析|读取|看一下|用视觉查看)?(?:一下)?(?:当前|这个|本会话的?)(?:浏览器|标签页|网页|页面|网站|选项卡).{0,42}(?:截图|截屏|画面|图中|图表|图片|颜色)/u.test(q.trim())||
    /^(?:please\s+)?(?:take (?:a )?screenshot of|screenshot|inspect|look at|read|analy[sz]e|check|describe|use)\s+(?:the\s+)?(?:current|active|this)\s+(?:browser|tab|web ?page|page)\b/i.test(q.trim())&&
    /\b(?:screenshot|screen shot|pixels?|colou?rs?|visually|image|chart|canvas)\b/i.test(q)
}
