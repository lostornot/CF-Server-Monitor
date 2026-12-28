import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { archiveTraffic,dailyTraffic,delta } from '../src/handlers/dailyTraffic.js';
import { buildHistoryId } from '../src/database/indexOptimization.js';

test('Counter rollback, reboot and billing reset',()=>{
  assert.deepEqual(delta([1,2,4,6,2,1],[2,5,6,1,1,1]),{down:3,up:2});
  assert.deepEqual(delta([1,10,4,6,2,1],[2,2,1,7,5,80000]),{down:1,up:3});
  assert.equal(delta([1,10,4,6,2,1],[2,2,1,1,1,80000]),null);
});
test('D1 UTC+8 date boundaries, rollover, new node, empty days and partition reuse',async t=>{
 const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',d1Databases:{DB:'traffic'}});
 t.after(()=>mf.dispose());
 const db=await mf.getD1Database('DB');
 for(const table of ['metrics_history','metrics_history_old']) await db.prepare('CREATE TABLE '+table+' (id INTEGER PRIMARY KEY,server_id TEXT,timestamp INTEGER,net_rx REAL,net_tx REAL,net_rx_monthly REAL,net_tx_monthly REAL,boot_time TEXT)').run();
 const midnight=Date.parse('2026-12-26T16:00:00Z');
 for(const [minute,value] of [[-3,4],[-1,5],[120,15],[620,35],[1439,50],[1441,60]]) {
   const ts=midnight+minute*60000;
   const table=minute<480?'metrics_history_old':'metrics_history';
   await db.prepare('INSERT INTO '+table+' VALUES(?,?,?,?,?,0,0,1)').bind(buildHistoryId(1,ts),'a',ts,value,value*2).run();
 }
 const x=await dailyTraffic(db,[{id:'a',history_partition_id:1},{id:'b',history_partition_id:1}],midnight+1442*60000);
 assert.equal(x.dates.at(-1),'2026-12-28');
 assert.deepEqual(x.values.a[5],{down:45,up:90,cycle:{rx:0,tx:0},partial:false});
 assert.deepEqual(x.values.a[6],{down:10,up:20,cycle:{rx:0,tx:0},partial:false});
 assert.equal(x.values.a[4].partial,true);
 await db.prepare('CREATE TABLE servers (id TEXT PRIMARY KEY, history_partition_id INTEGER)').run();
 await db.prepare("INSERT INTO servers VALUES ('a',1)").run();
 const now=midnight+1442*60000;
 await archiveTraffic(db,now);
 await archiveTraffic(db,now);
 for(const table of ['metrics_history','metrics_history_old']) await db.prepare('DELETE FROM '+table).run();
 const history=await dailyTraffic(db,[{id:'a',history_partition_id:1}],now,30);
 assert.equal(history.dates.length,30);
 assert.deepEqual(history.values.a[28],x.values.a[5]);
 assert.equal(history.values.a[29],null);
 await archiveTraffic(db,now+30*86400000);
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM traffic_days').first()).n,0);
 assert.equal(x.values.a[3],null);
 assert.ok(x.values.b.every(v=>v===null));
});
