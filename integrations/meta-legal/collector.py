#!/usr/bin/env python3
"""Collect Meta Legal via existing authorized SSH aliases; sync inventory from D1."""
import base64, concurrent.futures, datetime, glob, json, os, pathlib, re, shlex, subprocess, tempfile

SOURCE = 'meta-legal.DollyLocalizationConfig.country'
ROOT = pathlib.Path.home()/'.local/state/meta-legal'
CONFIG = pathlib.Path.home()/'.config/meta-legal/config.json'
REMOTE = r'''for f in 4 6; do
  printf 'STACK:%s\n' "$f"
  curl -q --noproxy '*' -"$f" -LsS --max-redirs 5 --proto-redir =https --connect-timeout 6 --max-time 12 -w '\nHTTP:%{http_code}\n' 'https://www.meta.com/legal/' | grep -oE '"DollyLocalizationConfig",\[\],\{"country":"[A-Z]{2}"|HTTP:[0-9]{3}' | sort -u
done'''

def utc():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()

def request(cfg, action, **extra):
    body=json.dumps(dict(schema=2,source=SOURCE,action=action,signed_at=utc(),**extra)).encode()
    with tempfile.NamedTemporaryFile(dir=ROOT) as f:
        f.write(body); f.flush()
        sig=subprocess.run(['openssl','pkeyutl','-sign','-rawin','-inkey',str(ROOT/'signing.pem'),'-in',f.name],check=True,capture_output=True).stdout
    r=subprocess.run(['curl','-q','--noproxy','*','-sS','--max-time','30','--fail-with-body','-H','Content-Type: application/json','-H','X-Meta-Signature: '+base64.b64encode(sig).decode(),'--data-binary','@-',cfg['endpoint'].rstrip('/')+'/'+action],input=body,capture_output=True)
    if r.returncode: raise RuntimeError('API '+action+' failed: '+r.stdout.decode(errors='replace')[:200])
    out=json.loads(r.stdout)
    if out.get('ok') is not True: raise RuntimeError('API '+action+' rejected')
    return out

def aliases(path=None, seen=None):
    """Only use explicit SSH aliases; never trust arbitrary panel names as addresses."""
    path=path or pathlib.Path.home()/'.ssh/config'
    seen=seen if seen is not None else set()
    path=path.resolve()
    if path in seen or not path.is_file(): return set()
    seen.add(path); out=set()
    for line in path.read_text().splitlines():
        try: parts=shlex.split(line,comments=True)
        except ValueError: continue
        if not parts: continue
        if parts[0].lower()=='host':
            out.update(x.lower() for x in parts[1:] if re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._-]*',x))
        elif parts[0].lower()=='include':
            for pattern in parts[1:]:
                pattern=os.path.expanduser(pattern)
                if not os.path.isabs(pattern): pattern=str(pathlib.Path.home()/'.ssh'/pattern)
                for file in glob.glob(pattern): out.update(aliases(pathlib.Path(file),seen))
    return out

def probe(alias):
    bad={f:{'status':'ssh_error'} for f in ('4','6')}
    if not alias: return bad
    try:
        cmd=['bash','-c',REMOTE] if alias=='@local' else ['ssh','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=8','-o','ForwardAgent=no',alias,REMOTE]
        p=subprocess.run(cmd,capture_output=True,text=True,timeout=38)
        if p.returncode: return bad
        out={}
        for f,body in re.findall(r'STACK:([46])\n(.*?)(?=STACK:|\Z)',p.stdout,re.S):
            codes=set(re.findall(r'"country":"([A-Z]{2})"',body))
            http=re.findall(r'HTTP:(\d{3})',body)
            out[f]={'status':'ok','region':codes.pop()} if http==['200'] and len(codes)==1 else {'status':'unknown','http':http[0] if http else None}
        return {f:out.get(f,{'status':'unknown'}) for f in ('4','6')}
    except (OSError,subprocess.TimeoutExpired): return bad

def iso(ms):
    return datetime.datetime.fromtimestamp(ms/1000,datetime.timezone.utc).isoformat() if isinstance(ms,(int,float)) and ms>0 else None

def main():
    ROOT.mkdir(mode=0o700,parents=True,exist_ok=True)
    cfg=json.loads(CONFIG.read_text())
    nodes=request(cfg,'nodes')['nodes']
    known=aliases()
    overrides={str(k).lower():v for k,v in cfg.get('aliases',{}).items()}
    local=cfg.get('local_name','').lower()
    def target(n):
        name=n['name'].lower()
        if name==local and local: return '@local'
        alias=overrides.get(name,name)
        return alias if isinstance(alias,str) and alias.lower() in known else None
    stamp=utc()
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        results=list(pool.map(lambda n:probe(target(n)),nodes))
    reports=[]; events=[]
    for n,observations in zip(nodes,results):
        try: prev=json.loads(n.get('meta_legal') or '{}')
        except (TypeError,ValueError): prev={}
        if not isinstance(prev,dict): prev={}
        stacks={}
        for f,obs in observations.items():
            old=prev.get('v'+f) or {}
            record={'observed':obs,'checked_at':stamp,'confirmed':old.get('confirmed'),'confirmed_at':iso(old.get('confirmedAt'))}
            if obs['status']=='ok':
                r=obs['region']
                if old.get('confirmed')==r: record.update(confirmed=r,confirmed_at=stamp)
                elif old.get('pending')==r:
                    record.update(confirmed=r,confirmed_at=stamp)
                    events.append({'at':stamp,'id':n['id'],'node':n['name'],'stack':f,'from':old.get('confirmed'),'to':r})
                else: record['pending']=r
            stacks[f]=record
        reports.append({'id':n['id'],'name':n['name'],'stacks':stacks})
    updated=0
    for i in range(0,len(reports),40):
        updated+=request(cfg,'ingest',checked_at=stamp,nodes=reports[i:i+40])['updated']
    tmp=ROOT/'latest-v2.tmp'; tmp.write_text(json.dumps({'schema':2,'checked_at':stamp,'nodes':reports},indent=2)+'\n');os.chmod(tmp,0o600);tmp.replace(ROOT/'latest-v2.json')
    if events:
        with (ROOT/'changes.jsonl').open('a') as f:
            for e in events: f.write(json.dumps(e)+'\n')
    print(json.dumps({'checked_at':stamp,'inventory':len(nodes),'updated':updated,'observed':{n['name']:r for n,r in zip(nodes,results)},'events':events},ensure_ascii=False),flush=True)

if __name__=='__main__': main()
