"""Studio boundary around the file graph, routing, and patch primitives."""
from pathlib import Path
import sys,json,ast,difflib,re
sys.path.insert(0, str(Path(__file__).resolve().parent))
import scheduler,native_policy,repair_patch

def schedule(d):
    tasks=d['tasks']
    # The upstream contract admits a single writer. Each isolated branch owns
    # a distinct artifact; output paths are reconciled later by the integrator.
    aliases={t['id']:'branch%d.py'%i for i,t in enumerate(tasks)}
    real={v:k for k,v in aliases.items()}
    graph=scheduler.compile_graph('',[dict(path=aliases[t['id']],spec=t['path']+' '+t['goal'],
        requires=[aliases[x] for x in t['deps']]) for t in tasks])
    ranks={}
    models=d['models']
    lanes=[m for m in models if m['local']]
    peers=[m for m in models if not m['local']]
    if not lanes:lanes=[models[0]];peers=models[1:]
    elif not peers:peers=lanes[1:];lanes=lanes[:1]
    for a in lanes:
        for b in peers:
            if len(graph)<2:continue
            stats=native_policy.Measurements(Path(d['stats']),identity={'capability_key':a['key']},cloud_model=b['key'],transport='studio-api')
            profiles={m:stats.profile(m) for m in ('local',b['key'])}
            plan,forecast,_,decision=native_policy.select(graph,profiles)
            ranks[a['id']+'+'+b['id']]=dict(assignment={real[p]:a['id'] if lane=='local' else b['id'] for p,lane in plan.items()},
                decision=decision,samples=forecast.get('real_samples'))
    return dict(waves=[[real[k] for k in w] for w in scheduler.waves(graph)],pairs=ranks,
        work={real[p]:{'tokens':n.tokens,'risk':n.risk} for p,n in graph.items()})

def record(d):
    for row in d['rows']:
        key=row['key']
        table=native_policy.Measurements(Path(d['stats']),identity={'capability_key':key},cloud_model=key,transport='studio-api')
        entry=dict(seconds=row['seconds'],nodes=[dict(ok=row['ok'],**row['work'])],purpose='initial',
            verification_basis='frozen-existing-tests' if row['verified'] else 'syntax-only',
            verified=int(row['verified']),kind='py',work=row['work']['tokens'],real_order=True,error=None if row['ok'] else 'failed')
        table.add([{**entry,'model':'local'},{**entry,'model':key}])
    return True

def hunks(base,changed):
    return [(a,b,changed[c:d]) for tag,a,b,c,d in difflib.SequenceMatcher(None,base,changed,autojunk=False).get_opcodes() if tag!='equal']

def union_import(a,b):
    if len(a)!=1 or len(b)!=1:return
    def parse(line):
        return re.fullmatch(r'(\s*from\s+\S+\s+import\s+)([\w, ]+)(\r?\n)?',line)
    x,y=parse(a[0]),parse(b[0])
    if x and y and x.group(1)==y.group(1):
        ax=[s.strip() for s in x.group(2).split(',')];by=[s.strip() for s in y.group(2).split(',')]
        if all(i.isidentifier() for i in ax+by):
            return [x.group(1)+', '.join(dict.fromkeys(ax+by))+(x.group(3) or '')]

def symbol_merge(base,left,right):
    # A restricted structural merge. Touch only independent top-level definitions
    # and additive imports. More complex module initialization needs review.
    defs=(ast.FunctionDef,ast.AsyncFunctionDef,ast.ClassDef)
    def parts(text):
        body=ast.parse(text).body
        if not all(isinstance(n,defs+(ast.Import,ast.ImportFrom)) for n in body):raise ValueError()
        if any(x.lstrip().startswith('#') for x in text.splitlines()):raise ValueError()
        imports=[];functions={}
        for n in body:
            if isinstance(n,defs):
                if n.decorator_list or n.name in functions:raise ValueError()
                functions[n.name]=(ast.dump(n),ast.get_source_segment(text,n))
            else:
                if functions:raise ValueError()
                imports.append(ast.get_source_segment(text,n))
        return imports,functions
    try:
        (bi,b),(li,l),(ri,r)=map(parts,(base,left,right))
    except (SyntaxError,ValueError):return
    if not set(b)<=set(l)&set(r) or not set(bi)<=set(li)&set(ri):return
    out=[]
    for name in dict.fromkeys([*b,*l,*r]):
        x,y,z=[v.get(name,(None,None)) for v in (b,l,r)]
        if y[0]==z[0] or z[0]==x[0]:item=y
        elif y[0]==x[0]:item=z
        else:return
        out.append(item[1])
    imports=list(dict.fromkeys(li+ri))
    bindings={}
    for statement in imports:
        node=ast.parse(statement).body[0]
        for alias in node.names:
            key=alias.asname or alias.name
            src=getattr(node,'module',''),alias.name
            if key=='*' or key in bindings and bindings[key]!=src:return
            bindings[key]=src
    if imports:out.insert(0,'\n'.join(imports))
    if not out:return
    return dict(code='\n\n\n'.join(out)+'\n',method='symbols')

def merge(d):
    base,left,right=(d[k] for k in ('base','left','right'))
    if left==right or base==right:return dict(code=left,method='identical')
    if base==left:return dict(code=right,method='fast-forward')
    if d.get('path','').endswith('.py'):
        semantic=symbol_merge(base,left,right)
        if semantic:return semantic
    b=base.splitlines(True)
    if len(b)>6500:raise ValueError('File too long for three-way merge')
    ops=hunks(b,left.splitlines(True))
    method='three-way'
    for i,j,lines in hunks(b,right.splitlines(True)):
        for k,(a,z,prior) in enumerate(ops):
            if (a,z,prior)==(i,j,lines):break
            if (a,z)==(i,j):
                fused=union_import(prior,lines)
                if fused and (not b[i:j] or union_import(b[i:j],fused)==fused):
                    ops[k]=(i,j,fused);method='import-union';break
                if i==j and all(x.startswith(('import ','from ')) for x in prior+lines):
                    ops[k]=(i,j,list(dict.fromkeys(prior+lines)));method='import-union';break
                return {'conflict':True,'line':i+1}
            if i<z and j>a or i==j and a<i<z or a==z and i<a<j:
                return {'conflict':True,'line':max(i,a)+1}
        else:ops.append((i,j,lines))
    for i,j,lines in sorted(ops,reverse=True):b[i:j]=lines
    return dict(code=''.join(b),method=method)

def check(d):
    content=d['code']
    if d['path'].endswith('.py'):
        tree=ast.parse(content)
        compile(content,d['path'],'exec')
        if d.get('before'):
            def top(t):
                return [f.name for f in t.body if isinstance(f,(ast.FunctionDef,ast.ClassDef,ast.AsyncFunctionDef))]
            after=top(tree);before=top(ast.parse(d['before']))
            if any(after.count(k)>max(1,before.count(k)) for k in set(after)):raise ValueError('Duplicate top-level definition')
            prev=ast.parse(d['before'])
            names=lambda t:{n.name for n in t.body if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef,ast.ClassDef)) and not n.name.startswith('_')}
            lost=names(prev)-names(tree)
            if lost:raise ValueError('Missing public definitions: '+','.join(sorted(lost)))
    return True

class UniqueMatchSource(str):
    """Honor the vendor patch API, including overlapping occurrences."""
    def count(self, old):
        first = self.find(old)
        if first == -1:
            return 0
        return 1 if self.rfind(old) == first else 2

    def replace(self, *args):
        return type(self)(super().replace(*args))


def owned_function(source,code,name):
    """Keep only the assigned top-level function, preserving unrelated definitions."""
    defs=(ast.FunctionDef,ast.AsyncFunctionDef)
    before,after=ast.parse(source),ast.parse(code)
    def find(tree):
        nodes=[n for n in tree.body if isinstance(n,defs) and n.name==name]
        if len(nodes)!=1 or nodes[0].decorator_list:
            raise ValueError("Expected one top-level function "+name)
        return nodes[0]
    old,new=find(before),find(after)
    if type(old)!=type(new) or ast.dump(old.args)!=ast.dump(new.args):
        raise ValueError("Keep original signature for "+name)
    lines=source.splitlines(keepends=True)
    lines[old.lineno-1:old.end_lineno]=[ast.get_source_segment(code,new)+"\n"]
    needed={n.id for n in ast.walk(new) if isinstance(n,ast.Name) and isinstance(n.ctx,ast.Load)}
    imports=[]
    for n in after.body:
        if isinstance(n,(ast.Import,ast.ImportFrom)):
            if any((a.asname or a.name.split('.')[0]) in needed for a in n.names):
                statement=ast.get_source_segment(code,n)
                if statement not in source.splitlines() and statement not in imports:imports.append(statement)
    if imports:
        index=0
        for n in before.body:
            if isinstance(n,(ast.Import,ast.ImportFrom)) or (n==before.body[0] and ast.get_docstring(before)):
                index=n.end_lineno
            else:break
        lines[index:index]=[x+'\n' for x in imports]
    return ''.join(lines)

def required_calls(d):
    """Check direct calls and imported aliases, excluding mere mentions."""
    tree=ast.parse(d["code"])
    aliases={}
    for n in ast.walk(tree):
        if isinstance(n, ast.ImportFrom) and n.module:
            for a in n.names:
                aliases[a.asname or a.name]=n.module+"."+a.name
        elif isinstance(n,ast.Import):
            for a in n.names:
                if a.asname: aliases[a.asname]=a.name
    actual=set()
    for n in ast.walk(tree):
        if not isinstance(n,ast.Call):continue
        f=n.func
        if isinstance(f,ast.Name):actual.add(aliases.get(f.id,f.id))
        elif isinstance(f,ast.Attribute) and isinstance(f.value,ast.Name):
            actual.add(aliases.get(f.value.id,f.value.id)+"."+f.attr)
    missing=sorted(set(d["required"])-actual)
    if missing:raise ValueError("Missing mandatory calls: "+", ".join(missing)+". Use their results directly, do not duplicate their logic.")
    return True

def main(d):
    op=d['op']
    if op=='required':return required_calls(d)
    if op=='extract':
        node=next((n for n in ast.parse(d['code']).body if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef)) and n.name==d['name']),None)
        if node is None:raise ValueError('Missing function '+d['name'])
        return ast.get_source_segment(d['code'],node)
    if op=='own':return owned_function(d['source'],d['code'],d['name'])
    if op=='schedule':return schedule(d)
    if op=='record':return record(d)
    if op=='merge':return merge(d)
    if op=='patch':return repair_patch.apply(UniqueMatchSource(d['code']),d['patch'])
    if op=='syntax':return check(d)
    raise ValueError('unsupported')
try:
    value=main(json.loads(sys.stdin.buffer.read().decode('utf8')))
    print(json.dumps({'value':value},ensure_ascii=True))
except Exception as e:
    print(json.dumps({'error':str(e)[:400]},ensure_ascii=True))

