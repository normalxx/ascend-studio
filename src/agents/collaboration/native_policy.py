"""Empirical request costs, tail latency and node recovery for the desktop router."""
from __future__ import annotations

from itertools import product
from hashlib import sha256
import json
from math import ceil
from statistics import median
import time

from scheduler import waves

from cloud_choice import DEFAULT_MODEL as PRIMARY, cloud_lane
LOCAL = 'local'


def quantile(values, fraction, default):
    if not values:
        return default
    values = sorted(values)
    return values[max(0, ceil(fraction * len(values)) - 1)]


class Measurements:
    def __init__(self, path, identity=None,cloud_mode='ask',cloud_model=PRIMARY,transport='studio-api'):
        self.path = path
        self.cloud_model=cloud_model
        self.rows = json.loads(path.read_text(encoding='utf8')) if path.exists() else []
        self.local_scope = None if identity is None else identity.get('capability_key') or sha256(json.dumps(
            {key:identity.get(key) for key in ('model','context','backend')},
            sort_keys=True,ensure_ascii=False).encode('utf8')).hexdigest()[:24]
        self.cloud_scope=sha256(json.dumps({'transport':transport,'mode':cloud_mode,'model':cloud_model,'protocol':'owned-text-node-2'},sort_keys=True).encode()).hexdigest()[:24]

    def add(self, rows):
        rows=[{**row,'local_scope':self.local_scope} if row['model']==LOCAL else {**row,'cloud_scope':self.cloud_scope} for row in rows]
        self.rows = (self.rows + rows)[-360:]
        temp = self.path.with_suffix('.tmp')
        temp.write_text(json.dumps(self.rows, ensure_ascii=False, indent=2), encoding='utf8')
        temp.replace(self.path)

    def profile(self, model):
        recent = [r for r in self.rows if r['model'] == model and
                  (r.get('local_scope')==self.local_scope if model==LOCAL else r.get('cloud_scope')==self.cloud_scope)][-60:]
        timed = [r for r in recent if not r.get('error')]
        timed_jobs = [r for r in timed if r['purpose'] != 'probe']
        billed = [r for r in recent if r.get('bill')]
        busy = any(r.get('error') == 'queue-full' and time.time()-r['observed_at'] < 600 for r in recent[-6:])
        dispatch = [r['desktop_s'] for r in timed if r.get('desktop_s') is not None]
        probes = [r['seconds'] for r in timed if r['purpose'] == 'probe']
        rates = [r['decode_tps'] for r in timed_jobs if r.get('decode_tps')]
        entries = [r for r in recent if r['purpose'] == 'initial' and r.get('nodes') and
                   r.get('verification_basis') in ('frozen-existing-tests','external-independent')]
        audits=[r['seconds'] for r in recent if r['purpose']=='oracle-review']
        return {'model':model,'busy':busy,
                'samples':len(recent),'bill_count':len(billed),
                'wait_samples':len(dispatch),'desktop_p50':median(dispatch) if dispatch else (0. if model==LOCAL else 6.),
                'desktop_p90':quantile(dispatch,.9,6.5 if model!=LOCAL else 0.),
                'short_p50':median(probes) if probes else (1. if model==LOCAL else 8.),
                'rate':median(rates) if rates else (43. if model==LOCAL else 38.),
                'oracle_p50':median(audits) if audits else 0.,'oracle_p90':quantile(audits,.9,0.),
                'verification_p50':median([r['early_verification_s'] for r in timed_jobs if r.get('early_verification_s') is not None]) if any(r.get('early_verification_s') is not None for r in timed_jobs) else .3,
                'cold_miss_p90':quantile([r['bill']['input']-r['bill']['cached'] for r in billed],.9,0),
                'rows':timed_jobs,'bills':billed,'initial':entries,'observations':recent}


def observation(attempt, graph=None):
    paths=attempt.get('paths',[])
    start=attempt.get('start_ms')
    actor=attempt['actor']
    return {'model':actor,'purpose':'repair' if attempt['purpose']=='early-repair' else attempt['purpose'],
            'real_order':True,'kind':'md' if paths and all(p.endswith('.md') for p in paths) else 'py',
            'unit_count':len(paths),'phases':attempt.get('phases') or {},'thought_level':attempt.get('thought_level'),
            'stream_chars':attempt.get('stream_chars'),
            'prefill_s':(attempt.get('prefill_ms') or 0)/1000,
            'output_tokens':attempt.get('output'),'reasoning_tokens':attempt.get('reasoning_tokens'),
            'seconds':max(0,attempt['seconds']),
            'desktop_s':attempt.get('desktop_submit_s'),
            'observed_at':((attempt.get('end_ms') or start or 0)/1000 or time.time()),'error':attempt.get('error'),
            'bill':attempt.get('bill'),'decode_tps':attempt.get('decode_tps'),
            'work':sum(graph[p].tokens for p in paths) if graph else 0,
            'nodes':attempt.get('profile_nodes',[]),'verified':attempt.get('verified'),
            'repair_format':attempt.get('repair_format'),
            'early_verification_s':attempt.get('early_verification_s'),
            'verification_basis':attempt.get('verification_basis','legacy-unspecified')}


def neighbors(rows, work, n=9):
    known=[r for r in rows if r['work']]
    return sorted(known,key=lambda r:abs(r['work']-work)/max(100,r['work'],work))[:n]


def learned_curve(rows, field, work, *, fixed=False):
    """Robust marginal cost. Tie the intercept to actual samples, shrink sparse slopes."""
    pairs=[(r['work'],field(r)) for r in rows if r['work']>0 and field(r) is not None]
    if not pairs:return None
    slopes=[(y-b)/(x-a) for i,(a,b) in enumerate(pairs) for x,y in pairs[i+1:] if abs(x-a)>=.25*max(x,a)]
    prior=0. if fixed else median(y/x for x,y in pairs)
    evidence=min(1.,len(slopes)/(len(pairs)+2))
    slope=max(0.,(1.-evidence)*prior+evidence*(median(slopes) if slopes else prior))
    projections=[max(y*.25,y+slope*(work-x)) for x,y in pairs]
    return median(projections),quantile(projections,.85,median(projections))


def actual_request(card,work):
    rows=card.get('order_history',[])
    if len(rows)<2:return None
    if card['model']==LOCAL:
        fixed=median(r.get('prefill_s',0) for r in rows)
        med,tail=learned_curve(rows,lambda r:max(.02,r['seconds']-r.get('prefill_s',0)),work)
        return med+fixed,tail+fixed,0.,0.
    streams=[r for r in rows if r.get('bill') and all((r.get('phases') or {}).get(k) is not None
             for k in ('first_s','thought_to_body_s','body_to_end_s'))]
    if len(streams)<2:return None
    waits=[r['phases']['first_s']+(r.get('desktop_s') or 0.) for r in streams]
    think=learned_curve(streams,lambda r:r['phases']['thought_to_body_s'],work,fixed=True)
    body=learned_curve(streams,lambda r:r['phases']['body_to_end_s'],work)
    point=learned_curve(streams,lambda r:r['bill']['credits'],work,fixed=True)
    center=median(waits)+think[0]+body[0]
    return center,max(center,quantile(waits,.85,0)+think[1]+body[1]),point[0],max(point)


def request(card, work, purpose):
    if purpose=='initial':
        empirical=actual_request(card,work)
        if empirical:return empirical
    durations=neighbors([r for r in card['rows'] if r['purpose']==purpose],work)
    if card['model']==LOCAL:
        if purpose=='repair':durations=[r for r in durations if r.get('repair_format') in ('patch','complete-owned-source')]
        times=[max(.15,r['seconds']-r['work']/card['rate'])+work/card['rate'] for r in durations]
        center=median(times) if times else 1.+(min(work,192) if purpose=='repair' else work)/card['rate']
        return center,quantile(times,.9,center+2.),0.,0.
    times=[max(card['short_p50']*.55,r['seconds']+(work-r['work'])/card['rate']) for r in durations]
    center=median(times) if times else card['short_p50']+work/card['rate']
    tail=quantile(times,.9,center+5.)
    if purpose=='repair':
        level=card.get('repair_effort')
        comparable=neighbors([r for r in card.get('observations',[]) if r.get('real_order')
            and r['purpose']==purpose and r.get('thought_level')==level and
            (not r.get('error') or (r.get('error')=='Native cloud node exceeded its measured request deadline'
             and (r.get('phases') or {}).get('no_body_observed_s') is not None))],work)
        if any(r.get('error') for r in comparable):
            # The eventual completion is unknown. These bounds may only raise the
            # forecast; neither an estimated bill nor a successful run is synthesized.
            bounds=[r['phases']['no_body_observed_s'] if r.get('error') else r['seconds'] for r in comparable]
            center=max(center,median(bounds))
            tail=max(tail,quantile(bounds,.9,center))
    bills=neighbors([r for r in card['bills'] if r['purpose']==purpose],work)
    if len(bills)<3:
        bills=neighbors(card['bills'],work) or card['bills']
    # Actual complete invoices incorporate the client wrapper and real cache hit variation.
    points=[r['bill']['credits'] for r in bills]
    credit=median(points) if points else .45
    return (card['desktop_p50']+center,
            card['desktop_p90']+max(center,tail),
            credit,max(credit,quantile(points,.85,credit)))


def failure(node, card):
    prior=min(.56,.08+.40*node.risk)
    failures=5*prior
    votes=5.
    for r in card['initial']:
        for sample in r['nodes']:
            weight=(min(node.tokens,sample['tokens'])/max(node.tokens,sample['tokens'])
                    / (1+4*abs(node.risk-sample['risk'])))
            failures+=weight*(1.-sample['ok'])
            votes+=weight
    return failures/votes


def repair(node, profiles, *, candidate=True, allow_local=True, slack=0.):
    cloud_id=cloud_lane(profiles)
    cloud_now,cloud_tail,cloud_credit,cost_tail=request(profiles[cloud_id],node.tokens,'repair')
    card=profiles[LOCAL]
    local_now,local_tail,_,_=request(card,node.tokens,'repair')
    past=[r['verified'] for r in card['rows'] if r['purpose']=='repair' and r.get('verified') is not None and
          r.get('verification_basis') in ('frozen-existing-tests','external-independent') and r.get('repair_format') in ('patch','complete-owned-source')]
    chance=(2.+sum(past))/(3.+len(past))*(1-.22*node.risk)*(.78 if not candidate else 1.)
    local_residual=max(0.,local_now-slack)
    prefer=allow_local and local_residual<chance*cloud_now
    if prefer:
        return {'local':True,'success':chance,'seconds':local_residual+(1-chance)*cloud_now,
                'tail':max(0.,local_tail-slack)+(1-chance)*cloud_tail,'credit':(1-chance)*cloud_credit,
                'credit_tail':(1-chance)*cost_tail,'local_seconds':local_now}
    return {'local':False,'success':chance,'seconds':cloud_now,'tail':cloud_tail,'credit':cloud_credit,
            'credit_tail':cost_tail,'local_seconds':local_now}


def estimate(graph, assignment, profiles, *, pure=False,early_verifiable=()):
    cloud_id=cloud_lane(profiles)
    elapsed=tail=credits=credits_tail=repair_expected=repair_credits=0.
    calls=0
    for wave in ([tuple(graph)] if pure else waves(graph)):
        parts={m:[graph[p] for p in wave if assignment[p]==m] for m in {assignment[p] for p in wave}}
        costs={m:request(profiles[m],sum(n.tokens for n in nodes),'initial') for m,nodes in parts.items()}
        cloud=costs.get(cloud_id)
        runtime=max(c[0] for c in costs.values())
        local_slack=max(0.,runtime-costs[LOCAL][0]-profiles[LOCAL].get('verification_p50',.3)) if LOCAL in costs else 0.
        elapsed+=runtime+.30
        tail+=max(c[1] for c in costs.values())+.30
        if cloud:
            calls+=1
            credits+=cloud[2]
            credits_tail+=cloud[3]
        for m,nodes in parts.items():
            for n in nodes:
                p= failure(n,profiles[m])
                independent=n.path in early_verifiable
                slack=local_slack if m==LOCAL and independent else 0.
                fix=repair(n,profiles,allow_local=not pure,slack=slack)
                local_slack=max(0.,local_slack-p*fix['local_seconds']) if slack and fix['local'] else local_slack
                repair_expected+=p*fix['seconds']
                repair_credits+=p*fix['credit']
                tail+=p*fix['tail']
                credits_tail+=p*fix['credit_tail']
    if not pure:
        elapsed+=profiles[LOCAL].get('oracle_p50',7.)
        tail+=profiles[LOCAL].get('oracle_p90',12.)
    return {'seconds':round(elapsed+repair_expected,3),'tail_seconds':round(tail,3),
            'credits':round(credits+repair_credits,4),'tail_credits':round(credits_tail,4),
            'initial_seconds':round(elapsed,3),'initial_credits':round(credits,4),
            'repair_seconds':round(repair_expected,3),'repair_credits':round(repair_credits,4),
            'cloud_requests':calls,'models':sorted(set(assignment.values())-{LOCAL})}


def select(graph, profiles, fits_local=lambda _paths: True,*,early_verifiable=()):
    cloud_id=cloud_lane(profiles)
    kind='md' if all(p.endswith('.md') for p in graph) else 'py'
    profiles={m:dict(card) for m,card in profiles.items()}
    for card in profiles.values():
        real=[r for r in card['rows'] if r.get('real_order') and r['purpose']=='initial' and r['work']>0]
        matched=[r for r in real if r.get('kind')==kind]
        card['order_history']=(matched if len(matched)>=2 else real)[-24:]
    reference={p:cloud_id for p in graph}
    cache={}
    primary=estimate(graph,reference,profiles,pure=True)
    if len(graph)<2:
        raise ValueError('Single-cloud collaboration requires at least two independent file contracts')
    previous=profiles[LOCAL]['initial'][-10:]
    successful=[r['work'] for r in previous if not r.get('error') and all(node['ok'] for node in r['nodes'])]
    cautious=len(successful)<2 or (len(previous)>=2 and
                                    all(not all(n['ok'] for n in r['nodes']) for r in previous[-2:]))
    growth=1.+min(.75,.12*len(successful))
    capacity=max(successful,default=0)*growth
    if not cautious and all(len(card['order_history'])>=2 for card in profiles.values()):
        # One lane can do additional verified work during the other lane's actual latency.
        measured=profiles[LOCAL]['order_history']
        rates=[r['work']/max(.25,r['seconds']) for r in measured if r.get('verified')==1]
        cloud=request(profiles[cloud_id],min(n.tokens for n in graph.values()),'initial')
        if rates:capacity=max(capacity,median(rates)*cloud[0])
    graph_waves=waves(graph)

    def cost(a):
        key=tuple(a.get(p,cloud_id) for p in graph)
        if key not in cache:
            cache[key]=estimate(graph,dict(zip(graph,key)),profiles,early_verifiable=early_verifiable)
        return cache[key]

    def rank(c):
        return (max(c['tail_seconds']/primary['tail_seconds'],c['tail_credits']/max(.01,primary['tail_credits'])),
                c['credits'],c['seconds'],c['cloud_requests'])

    context_fits={}
    context_queries=0
    def valid(plan):
        nonlocal context_queries
        paths=[p for p,m in plan.items() if m==LOCAL]
        if cautious and len(paths)>1:
            return False
        for wave in graph_waves:
            group=tuple(p for p in wave if plan.get(p)==LOCAL)
            if len(group)>1 and sum(graph[p].tokens for p in group)>capacity:
                return False
            if group:
                context_queries+=1
                if group not in context_fits:
                    context_fits[group]=fits_local(group)
                if not context_fits[group]:
                    return False
        return True

    frontier=[{}]
    for p in graph:
        groups={}
        for a,m in product(frontier,(LOCAL,cloud_id)):
            candidate={**a,p:m}
            if valid(candidate):
                groups.setdefault(frozenset(candidate.values()),[]).append(candidate)
        frontier=[a for group in groups.values() for a in sorted(group,key=lambda a:rank(cost(a)))[:12]]
    options=[(a,cost(a)) for a in frontier if set(a.values())=={LOCAL,cloud_id}]
    if not options:
        raise ValueError('当前本地上下文容不下任何协同节点，请缩短规格、拆小文件或提高上下文。')
    witnessed=[item for item in options if all(path in early_verifiable for path,lane in item[0].items() if lane==LOCAL)]
    if witnessed:
        options=witnessed
    if cautious:
        # On the first actual jobs, choose the smallest feasible independent contribution.
        def pilot_order(item):
            candidate,score=item
            node=next(graph[path] for path,lane in candidate.items() if lane==LOCAL)
            return bool(node.requires),node.path not in early_verifiable,node.risk,node.tokens,rank(score)
        plan,forecast=min(options,key=pilot_order)
    else:
        plan,forecast=min(options,key=lambda e:rank(e[1]))
    expected=(forecast['seconds']+.5<primary['seconds'] and forecast['credits']+.005<primary['credits']
              and forecast['tail_seconds']<primary['tail_seconds'] and forecast['tail_credits']<primary['tail_credits'])
    decision='single-local-pilot' if cautious else 'single-estimated' if expected else 'single-measured'
    forecast=dict(forecast,capacity_work=round(capacity,1),measurement_kind=kind,
                  context_queries=context_queries,context_checks=len(context_fits),
                  real_samples={m:len(c['order_history']) for m,c in profiles.items()},
                  assigned_work={m:sum(n.tokens for p,n in graph.items() if plan[p]==m) for m in (LOCAL,cloud_id)})
    return plan,forecast,primary,decision
