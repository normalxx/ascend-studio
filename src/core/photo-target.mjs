import {forbidsNetwork,localInference} from './intent.mjs'

// Restrict the negation to the transfer itself. "Don't translate" and
// "describe the uploaded image" must not disable an approved destination.
function forbidsPhotoTransfer(question) {
  const text=String(question).normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/g,'')
  const compact=text.replace(/\s+/g,'')
  return /(?:不要|禁止|不许|不允许|不得|不可|不能|无需|不用|别|勿|严禁|不)(?:再|直接|擅自|对外)?(?:将|把)?(?:我的|本次|这次)?(?:这张|该张|这幅|这个|这些|这份|该|本)?(?:图片|照片|相片|图像|截图|原图|图|文件|附件|它们?)?(?:上传|外发|外传|传到|传给|传至|发到|发给|发至|发送|分享|传输|上云|联网)/.test(compact) ||
    /\b(?:do not|don['’]t|never|no|without|must not|avoid)\s+(?:ever\s+|any\s+)?(?:upload(?:s|ing)?|shar(?:e|ing)|send(?:ing)?|transmit(?:ting)?|forward(?:ing)?)\b/i.test(text)
}

// The composer explains a blocked selection before the draft is consumed.
// The main process independently checks the same rule again at dispatch.
export function externalPhotoIssue(session,question,hasFiles=false) {
  if (hasFiles) return '请分开发送图片和文本附件。'
  if(session?.offline || session?.location==='local' || forbidsNetwork(question) || localInference(question) ||
     forbidsPhotoTransfer(question))
    return '本轮禁止外发，请选择本机识别。'
}

// Native projector takes precedence. Bind the independent reader's drafts
// to the current chat and text model, even if that model is not loaded.
export function photoTarget(session,local,reader,external=false){
  if(!session)return
  if(local?.tuning?.vision||(!reader&&!external))return local
  const binding=JSON.stringify(['photo',session.id,session.provider,session.localId,local?.pid])
  return {photoReader:reader,binding,requiresExternal:!reader}
}
