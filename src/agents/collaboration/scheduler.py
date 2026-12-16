"""Local work graph, measured scheduling, and isolated file envelopes."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path, PurePosixPath
import re

NAME = r'[A-Za-z0-9_][A-Za-z0-9_./-]{0,100}\.(?:py|js|html|css|json|md)'
TITLE = re.compile(r'^#{2,4}\s+[\x60]?(' + NAME + r')[\x60]?\s*$', re.M)
FILE = re.compile(r'^<<<FILE (' + NAME + r')>>>[ \t]*\r?$', re.M)

@dataclass(frozen=True)
class Node:
    path: str
    spec: str
    requires: tuple[str,...]
    interfaces: tuple[str,...]
    tokens: int
    risk: float

def path_key(value: str) -> str:
    key=PurePosixPath(value)
    if not re.fullmatch(NAME,value) or key.is_absolute() or '..' in key.parts or key.as_posix()!=value:
        raise ValueError(f'invalid file path: {value}')
    # On Windows two path spellings must not resolve to one writer.
    if any(p.split('.')[0].upper() in {'CON','PRN','AUX','NUL',*(f'COM{i}' for i in range(1,10)),
                                     *(f'LPT{i}' for i in range(1,10))} for p in key.parts):
        raise ValueError(f'reserved file path: {value}')
    return value

def estimate(spec, artifact_edges, interface_edges):
    words=len(re.findall(r'[\w-]+',spec))
    conditions=len(re.findall(r'\b(?:reject|invalid|except|each|exactly|otherwise|merge|ordering|deduplicate)\b',spec,re.I))
    clauses=len(re.findall(r'[;；。\n]',spec))
    tokens=min(3200,max(200,125+max(4*words,len(spec.encode('utf8'))//4)+18*conditions+35*artifact_edges))
    risk=min(.95,.16+.032*conditions+.01*min(20,clauses)+.04*interface_edges+.07*artifact_edges)
    return tokens,risk

def compile_graph(brief: str, proposals: list[dict] | None = None) -> dict[str,Node]:
    """Compile explicit file contracts or a local planner's structured proposal."""
    if proposals is None:
        titles=list(TITLE.finditer(brief))
        if not titles:
            return {}
        proposals=[]
        for i,title in enumerate(titles):
            end=titles[i+1].start() if i+1<len(titles) else len(brief)
            spec=brief[title.end():end].strip()
            requires=re.findall(NAME, ' '.join(re.findall(r'(?im)^requires artifacts?\s*:\s*(.+)$',spec)))
            proposals.append({'path':title.group(1),'spec':spec,'requires':requires})
    if not 1<=len(proposals)<=12:
        raise ValueError('planner must provide 1–12 file work units')
    paths={path_key(x['path']) for x in proposals}
    if len({p.casefold() for p in paths})!=len(proposals):
        raise ValueError('multiple writers for one file')
    graph={}
    for row in proposals:
        path,spec=row['path'],row['spec'].strip()
        deps=tuple(dict.fromkeys(row.get('requires') or ()))
        if not spec or len(spec)>4500 or path in deps or not set(deps)<=paths:
            raise ValueError(f'invalid contract for {path}')
        refs=set(row.get('interfaces') or ())
        for other in paths - {path}:
            stem=PurePosixPath(other).stem
            if other in spec or re.search(r'\b'+re.escape(stem)+r'\.[a-zA-Z_]',spec):
                refs.add(other)
        if path in refs or not refs<=paths:
            raise ValueError(f'invalid interface reference for {path}')
        interfaces=tuple(sorted(refs-set(deps)))
        tokens,risk=estimate(spec,len(deps),len(interfaces))
        graph[path]=Node(path,spec,deps,interfaces,tokens,risk)
    waves(graph)
    return graph

def waves(graph):
    remaining=set(graph)
    out=[]
    while remaining:
        ready=tuple(p for p in graph if p in remaining and not (set(graph[p].requires)&remaining))
        if not ready:
            raise ValueError('artifact dependencies contain a cycle')
        out.append(ready)
        remaining.difference_update(ready)
    return out

def workspace_path(root: Path, rel: str) -> Path:
    path=(root/path_key(rel)).resolve()
    if not path.is_relative_to(root.resolve()):
        raise ValueError(f'outside delivery boundary: {rel}')
    return path

def work_prompt(brief,graph,paths,known=None,failures=()):
    known=known or {}
    specs='\n'.join(f'- {p}: {graph[p].spec}' for p in paths)
    deps={d for p in paths for d in (*graph[p].requires,*graph[p].interfaces)} - set(paths)
    context=[f'Dependency contract {p}: {graph[p].spec}' for p in sorted(deps)]
    material={d for p in paths for d in graph[p].requires}
    if known:
        for dep in sorted(material & known.keys()):
            context.append(f'Upstream artifact {dep} (read only):\n{known[dep][:3500]}')
    if failures:
        for dep in sorted((deps-material) & known.keys()):
            context.append(f'Accepted dependency {dep} (read only):\n{known[dep][:3500]}')
    directive=('Implement ONLY these assigned files. Other files are independently implemented against the '
               'same declared contracts. Do not duplicate, change, or output them. Keep it concise.')
    failure_text=('\nRepair the assigned file using this evidence. Emit one final version.\n'
                  +'\n'.join(failures)[:3400]) if failures else ''
    context_text=('\n'+ '\n'.join(context)) if context else ''
    envelope='\n'.join('<<<FILE '+p+'>>>' for p in paths)
    heading=TITLE.search(brief)
    objective=brief[:heading.start()].strip() if heading else brief
    return f'{directive}\n{objective}\nAssigned:\n{specs}{context_text}{failure_text}\nExpected file markers:\n{envelope}'
