// Signed inventory and region reports for CF Server Monitor. No fleet IDs in code.
const SOURCE = 'meta-legal.DollyLocalizationConfig.country';
const bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const region = x => typeof x === 'string' && /^[A-Z]{2}$/.test(x) ? x : null;
const reply = (obj, status=200) => Response.json(obj,{status,headers:{'Cache-Control':'no-store'}});
export default {async fetch(req, env) {
  const path = new URL(req.url).pathname;
  if(req.method !== 'POST' || !['/nodes','/ingest'].includes(path)) return reply({error:'Not found'},404);
  const signature=req.headers.get('X-Meta-Signature');
  if(!signature || signature.length!==88) return reply({error:'Unauthorized'},401);
  if(Number(req.headers.get('Content-Length'))>262144) return reply({error:'Too large'},413);
  try {
    const body=await req.arrayBuffer();
    if(body.byteLength>262144) return reply({error:'Too large'},413);
    const key=await crypto.subtle.importKey('spki',bytes(env.PUBLIC_KEY),{name:'Ed25519'},false,['verify']);
    if(!await crypto.subtle.verify('Ed25519',key,bytes(signature),body)) return reply({error:'Unauthorized'},401);
    const p=JSON.parse(new TextDecoder().decode(body));
    const now=Date.now(), signed=Date.parse(p.signed_at);
    if(p.schema!==2 || p.source!==SOURCE || p.action!==path.slice(1) || !Number.isFinite(signed) || Math.abs(now-signed)>300000) return reply({error:'Invalid request'},400);
    if(path==='/nodes'){
      const rows=await env.DB.prepare('SELECT id,name,meta_legal FROM servers ORDER BY id').all();
      return reply({ok:true,nodes:rows.results});
    }
    const ts=Date.parse(p.checked_at);
    if(!Number.isFinite(ts)||ts>now+60000||now-ts>900000||!Array.isArray(p.nodes)||p.nodes.length>40) return reply({error:'Invalid report'},400);
    const stmts=[], seen=new Set();
    for(const n of p.nodes){
      if(typeof n.id!=='string'||!n.id||typeof n.name!=='string'||seen.has(n.id)) return reply({error:'Invalid node'},400);
      seen.add(n.id);
      const out={at:ts,source:'Meta Legal'};
      for(const f of ['4','6']){
        const s=n.stacks?.[f], status=s?.observed?.status;
        if(!['ok','unknown','ssh_error'].includes(status)) return reply({error:'Invalid stack'},400);
        const c=region(s.observed.region),last=Date.parse(s.confirmed_at);
        if(status==='ok'&&!c) return reply({error:'Invalid region'},400);
        out['v'+f]={status,region:status==='ok'?c:null,confirmed:region(s.confirmed),confirmedAt:Number.isFinite(last)&&last<=ts?last:null,pending:region(s.pending)};
      }
      stmts.push(env.DB.prepare("UPDATE servers SET meta_legal=? WHERE id=? AND name=? AND (meta_legal IS NULL OR CASE WHEN json_valid(meta_legal) THEN coalesce(json_extract(meta_legal,'$.at'),0) ELSE 0 END < ?)").bind(JSON.stringify(out),n.id,n.name,ts));
    }
    const result=stmts.length?await env.DB.batch(stmts):[];
    return reply({ok:true,updated:result.reduce((n,r)=>n+(r.meta?.changes||0),0)});
  }catch(e){return reply({error:'Invalid request or database failure'},400);}
}};
