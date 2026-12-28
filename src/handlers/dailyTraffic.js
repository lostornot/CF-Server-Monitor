import { getHistoryIdRange } from '../database/indexOptimization.js';
import { checkAuth, hasAppPasswordAccess, simpleAuthResponse } from '../middleware/auth.js';
import { getAllServers } from '../utils/cache.js';
import { createSuccessResponse } from '../utils/errors.js';

const DAY = 86400000;
const OFFSET = 8 * 3600000;
const TOLERANCE = 5 * 60000;

// Two indexed seeks per day. Always check server_id because partition IDs are reused.
function edge(table, order, lo=0, hi=1) {
  return `(SELECT json_array(timestamp,net_rx,net_tx,net_rx_monthly,net_tx_monthly,boot_time)
    FROM ${table} WHERE id >= json_extract(w.value,'$[${lo}]') AND id < json_extract(w.value,'$[${hi}]')
      AND server_id = json_extract(w.value,'$[2]') ORDER BY id ${order} LIMIT 1)`;
}

export function delta(a,b) {
  if (!a || !b || b[0] <= a[0]) return null;
  const restarted = Number(a[5]) && Number(b[5]) && Math.abs(Number(b[5])-Number(a[5])) > 60000;
  // Interface counters survive a billing reset. Monthly counters can bridge a reboot.
  for (const i of restarted ? [3] : [1,3]) {
    if (![a[i],a[i+1],b[i],b[i+1]].every(Number.isFinite)) continue;
    const down=b[i]-a[i], up=b[i+1]-a[i+1];
    if (down>=0 && up>=0 && (b[i] || b[i+1])) return {down,up};
  }
  return null;
}

export async function dailyTraffic(db, servers, now=Date.now(), count=7) {
  const midnight = Math.floor((now+OFFSET)/DAY)*DAY-OFFSET;
  const days = Array.from({length:count},(_,i)=>midnight+(i-count+1)*DAY);
  const dates=days.map(ts=>new Date(ts+OFFSET).toISOString().slice(0,10));
  const values=Object.fromEntries(servers.map(s=>[s.id,Array(count).fill(null)]));
  if (!servers.length) return {dates,values,asOf:now};
  if (await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='traffic_days'").first()) {
    const {results}=await db.prepare(`SELECT server_id,day,point FROM traffic_days
      WHERE day>=? AND day<? AND server_id IN (SELECT value FROM json_each(?))`)
      .bind(dates[0],dates.at(-1),JSON.stringify(servers.map(s=>s.id))).all();
    for (const r of results) values[r.server_id][dates.indexOf(r.day)]=JSON.parse(r.point);
  }
  const tables=['metrics_history'];
  if (await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='metrics_history_old'").first()) {
    tables.push('metrics_history_old');
  }
  const windows = servers.filter(s=>s.history_partition_id>0).flatMap(s=>
    days.map((start,i)=>{
      // Older samples have already rotated out. Never replace a saved full day with a fragment.
      if (start<midnight-14*DAY || values[s.id][i]) return null;
      const {startId,endId}=getHistoryIdRange(s.history_partition_id,start-TOLERANCE,start+DAY);
      return [startId,endId,s.id,i,getHistoryIdRange(s.history_partition_id,start).startId];
    }).filter(Boolean));
  for (let offset=0;offset<windows.length;offset+=140) {
    const part=windows.slice(offset,offset+140);
    const sql=tables.map(table=>`SELECT w.key AS idx,COALESCE(${edge(table,'DESC',0,4)},${edge(table,'ASC',4,1)}) AS firstRow,
        ${edge(table,'DESC',4,1)} AS lastRow FROM json_each(?1) w`).join(' UNION ALL ');
    const {results}=await db.prepare(sql).bind(JSON.stringify(part)).all();
    const groups=part.map(()=>[]);
    for (const row of results) {
      for (const json of [row.firstRow,row.lastRow]) if (json) groups[row.idx].push(JSON.parse(json));
    }
    part.forEach(([, ,id,i],idx)=>{
      const rows=groups[idx].sort((a,b)=>a[0]-b[0]);
      const start=days[i], end=Math.min(now,start+DAY);
      const first=rows[0], last=rows.at(-1);
      const usage=delta(first,last);
      if (!last || last[0]<start) return;
      const cycle=[last[3],last[4]].every(Number.isFinite) ? {rx:last[3],tx:last[4]} : null;
      if (usage || cycle) values[id][i]={
        ...(usage || {down:null,up:null}),cycle,
        partial:!usage || first[0]>start+TOLERANCE || last[0]<end-TOLERANCE
      };
    });
  }
  return {dates,values,asOf:now};
}

// Run independently of dashboard visits. Only archive completed UTC+8 days.
export async function archiveTraffic(db,now=Date.now()) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS traffic_days (
    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    day TEXT NOT NULL, point TEXT NOT NULL, PRIMARY KEY (server_id,day)
  )`).run();
  const {results:servers}=await db.prepare('SELECT id,history_partition_id FROM servers').all();
  const {dates,values}=await dailyTraffic(db,servers,now,30);
  const rows=[];
  for (const [id,series] of Object.entries(values)) {
    series.slice(0,-1).forEach((point,i)=>{
      if (point) rows.push([id,dates[i],point]);
    });
  }
  const batch=[db.prepare('DELETE FROM traffic_days WHERE day<?').bind(dates[0])];
  for(let i=0;i<rows.length;i+=100) {
    batch.push(db.prepare(`INSERT OR IGNORE INTO traffic_days(server_id,day,point)
      SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]')
      FROM json_each(?)`).bind(JSON.stringify(rows.slice(i,i+100))));
  }
  await db.batch(batch);
}

export async function handleDailyTraffic(request,env,sys) {
  const privateAccess=await checkAuth(request,env,sys) || hasAppPasswordAccess(request,sys);
  if (sys.is_public!=='true' && !privateAccess) return simpleAuthResponse();
  const servers=sys.show_tf==='true' ? await getAllServers(env.DB,privateAccess) : [];
  const count=new URL(request.url).searchParams.get('days')==='30'?30:7;
  return createSuccessResponse(await dailyTraffic(env.DB,servers,Date.now(),count),{'Cache-Control':'private, no-store'});
}
