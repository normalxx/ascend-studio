// Native projector takes precedence. Bind the independent reader's drafts
// to the current chat and text model, even if that model is not loaded.
export function photoTarget(session,local,reader,external=false){
  if(!session)return
  if(local?.tuning?.vision||(!reader&&!external))return local
  const binding=JSON.stringify(['photo',session.id,session.provider,session.localId,local?.pid])
  return {photoReader:reader,binding,requiresExternal:!reader}
}
