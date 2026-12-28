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

export async function dailyTraffic(db, servers, now=Date.now()) {
  const midnight = Math.floor((now+OFFSET)/DAY)*DAY-OFFSET;
  const days = Array.from({length:7},(_,i)=>midnight+(i-6)*DAY);
  const values = {};
  const tables=['metrics_history'];
  if (await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='metrics_history_old'").first()) {
    tables.push('metrics_history_old');
  }
  const windows = servers.filter(s=>s.history_partition_id>0).flatMap(s=>
    days.map((start,i)=>{
      const {startId,endId}=getHistoryIdRange(s.history_partition_id,start-TOLERANCE,start+DAY);
      return [startId,endId,s.id,i,getHistoryIdRange(s.history_partition_id,start).startId];
    }));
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
      const series=values[id]??=Array(7).fill(null);
      if (usage && last[0]>=start) series[i]={...usage,partial:first[0]>start+TOLERANCE || last[0]<end-TOLERANCE};
    });
  }
  return {dates:days.map(ts=>new Date(ts+OFFSET).toISOString().slice(0,10)),values,asOf:now};
}

export async function handleDailyTraffic(request,env,sys) {
  const privateAccess=await checkAuth(request,env,sys) || hasAppPasswordAccess(request,sys);
  if (sys.is_public!=='true' && !privateAccess) return simpleAuthResponse();
  const servers=sys.show_tf==='true' ? await getAllServers(env.DB,privateAccess) : [];
  return createSuccessResponse(await dailyTraffic(env.DB,servers),{'Cache-Control':'private, no-store'});
}
