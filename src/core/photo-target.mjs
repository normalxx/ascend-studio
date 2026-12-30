import {forbidsNetwork,localInference} from './intent.mjs'

// The composer explains a blocked selection before the draft is consumed.
// The main process independently checks the same rule again at dispatch.
export function externalPhotoIssue(session,question,hasFiles=false) {
  if (hasFiles) return '请分开发送图片和文本附件。'
  if(session?.offline || session?.location==='local' || forbidsNetwork(question) || localInference(question) ||
     /(?:不要|禁止|不许|不允许|别)\s*(?:将|把)?(?:图片|照片|这张图)?\s*(?:上传|外发|传到云端|发送图片|发送照片)|\b(?:do not|don['’]t|never)\s+(?:share|upload|send (?:this|the) (?:image|photo|picture))\b/i.test(question))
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
