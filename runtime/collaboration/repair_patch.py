"""Apply bounded exact-text repairs to a single owned source; never guess a match."""
import json
import ast


def apply(source,text):
    decoder=json.JSONDecoder();payload=None
    for index,char in enumerate(text):
        if char!='{':continue
        try:payload,_=decoder.raw_decode(text[index:])
        except ValueError:continue
        if isinstance(payload,dict) and ('old' in payload or 'edits' in payload):break
        payload=None
    if payload is None:raise ValueError('Repair must return a JSON exact-text patch')
    edits=payload.get('edits',[payload])
    if not isinstance(edits,list) or not 1<=len(edits)<=4:raise ValueError('Invalid patch operation count')
    result=source
    for edit in edits:
        if not isinstance(edit,dict):raise ValueError('Invalid patch operation')
        old,new=edit.get('old'),edit.get('new')
        if not isinstance(old,str) or not old or not isinstance(new,str) or old==new:
            raise ValueError('Repair must describe a nonempty actual change')
        if result.count(old)!=1:raise ValueError('Repair text must match exactly once')
        result=result.replace(old,new,1)
    return result


def decode(source,text,path):
    try:return apply(source,text),'patch'
    except ValueError as original_error:
        from file_transport import extract
        candidate=extract(text,[path]).get(path)
        def public(s):
            return {n.name for n in ast.parse(s).body if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef,ast.ClassDef)) and not n.name.startswith('_')}
        if candidate and not candidate.issue and candidate.source!=source:
            if public(source)<=public(candidate.source):return candidate.source,'complete-owned-source'
        raise original_error
