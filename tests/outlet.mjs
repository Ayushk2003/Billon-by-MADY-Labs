import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const dir = await mkdtemp(join(tmpdir(),'billon-api-'));
const port = process.env.BILLON_TEST_PORT || '18787';
const origin = 'http://127.0.0.1:' + port;
const db = join(dir,'test.sqlite');
const pass = 'throwaway-test-1234';
const users = ['manager','cashier','kitchen'].map(role=>({username:role,password:pass,role}));
let child;
async function start() {
  child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs',import.meta.url))], { env: {...process.env, BILLON_HOST:'127.0.0.1',BILLON_ORIGIN:origin,BILLON_DB:db,BILLON_PORT:port,BILLON_USERS:JSON.stringify(users)} });
  const stderr=[];
  child.stderr.on('data',data=>stderr.push(data));
  const [chunk] = await Promise.race([
    once(child.stdout,'data'),
    once(child,'exit').then(()=>{throw Error(Buffer.concat(stderr).toString());}),
  ]);
  assert.match(String(chunk),/Billon outlet server at/);
}
async function stop() {
  if(!child || child.exitCode!==null || child.signalCode!==null) return;
  const ended=once(child,'exit');
  child.kill();
  await ended;
}
async function get(path, cookie) {
  return fetch(origin+path,{headers: cookie ? {cookie}: {}});
}
async function post(path, data, cookie, from=origin) {
  return fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:from,...(cookie?{cookie}:{})},body:JSON.stringify(data)});
}
async function login(user) {
  const res=await post('/api/login',{username:user,password:pass});
  assert.equal(res.status,200);
  assert.deepEqual(await res.json(),{authenticated:true,username:user,role:user});
  const cookie=res.headers.get('set-cookie');
  assert.match(cookie,/HttpOnly; SameSite=Strict/);
  return cookie.split(';')[0];
}
const cmd=(role,type,payload,idempotencyKey=randomUUID())=>post('/api/commands',{type,payload,idempotencyKey},role);
const status=async (response,wanted)=> {
  const res=await response;
  if(res.status!==wanted) assert.fail('Expected '+wanted+', got '+res.status+': '+await res.text());
  return res;
};

try {
  await start();
  assert.deepEqual(await (await get('/api/session')).json(),{authenticated:false});
  await status(get('/api/state'),401);
  await status(post('/api/login',{username:'manager',password:'wrong'}),401);
  const manager=await login('manager');
  const cashier=await login('cashier');
  const kitchen=await login('kitchen');
  const workspace=await status(get('/workspace.html'),200);
  assert.match(await workspace.text(), /<html data-billon-shared /);
  const file=await status(get('/commands.mjs'),200);
  assert.match(file.headers.get('content-type'),/^text\/javascript/);
  assert.match(file.headers.get('x-content-type-options'),/nosniff/);
  await status(get('/.billon.sqlite'),404);
  await status(get('/api/backup',cashier),403);
  await status(post('/api/commands',{type:'order',payload:{source:'Dine-in', table:'T1'},idempotencyKey:randomUUID()},cashier,'https://unrelated.example'),403);
  await status(cmd(kitchen,'order',{source:'Dine-in',table:'T1'}),403);
  const key=randomUUID();
  const draft={source:'Dine-in',table:'T1'};
  const opened=await (await status(cmd(cashier,'order',draft,key),200)).json();
  const orderId=opened.result;
  assert.equal((await (await status(cmd(cashier,'order',draft,key),200)).json()).result,orderId);
  await status(cmd(cashier,'order',{...draft,table:'T2'},key),409);
  await status(cmd(cashier,'order',draft),422);
  await status(cmd(cashier,'line',{orderId,id:'margherita',delta:1}),200);
  await status(cmd(cashier,'send',{orderId}),200);
  const kitchenState=await (await status(get('/api/state',kitchen),200)).json();
  assert.equal(kitchenState.state.orders[0].tickets[0].status,'Queued');
  assert.equal(kitchenState.state.orders[0].lines[0].name,'Margherita');
  assert.equal(kitchenState.state.orders[0].lines[0].price,undefined);
  await status(cmd(cashier,'ticket',{orderId,index:0}),403);
  await status(cmd(kitchen,'ticket',{orderId,index:0}),200);
  await status(cmd(kitchen,'ticket',{orderId,index:0}),200);
  await status(cmd(cashier,'payment',{orderId,tender:'Cash'}),200);
  await status(cmd(cashier,'payment',{orderId,tender:'Cash'}),422);
  let result=await (await status(get('/api/audit',manager),200)).json();
  assert.equal(result.entries.length,6);
  const exportRes=await status(get('/api/backup',manager),200);
  assert.match(exportRes.headers.get('content-disposition'),/^attachment/);
  const exported=await exportRes.json();
  assert.equal(exported.audit.length,6);
  assert.equal(exported.state.stock.find(s=>s.id==='flour').qty,8280);
  await status(post('/api/logout',{},kitchen),200);
  await status(get('/api/state',kitchen),401);
  await stop();
  await start();
  await status(get('/api/state',manager),401);
  const newCashier=await login('cashier');
  const persisted=await (await status(get('/api/state',newCashier),200)).json();
  assert.equal(persisted.state.orders.length,1);
  assert.equal(persisted.state.orders[0].status,'Paid');
  assert.equal((await (await status(cmd(newCashier,'order',draft,key),200)).json()).result,orderId);
  const duplicateTable = {source:'Dine-in',table:'T8'};
  const parallel = await Promise.all([cmd(newCashier,'order',duplicateTable),cmd(newCashier,'order',duplicateTable)]);
  assert.deepEqual(parallel.map(r=>r.status).sort(), [200,422]);
  const sharedKey = randomUUID();
  const parallelRetry = await Promise.all([
    cmd(newCashier,'order',{source:'Takeaway'},sharedKey),
    cmd(newCashier,'order',{source:'Takeaway'},sharedKey),
  ]);
  assert.deepEqual(parallelRetry.map(r=>r.status), [200,200]);
  const parallelPayloads = await Promise.all(parallelRetry.map(r=>r.json()));
  assert.equal(parallelPayloads[0].result,parallelPayloads[1].result);
  assert.equal((await (await get('/api/state',newCashier)).json()).state.orders.length,3);
  const newManager=await login('manager');
  const newKitchen=await login('kitchen');
  await status(post('/api/guest-links',{table:'T3'}),401);
  await status(post('/api/guest-links',{table:'T3'},newKitchen),403);
  await status(post('/api/guest-links',{table:'T99'},newCashier),422);
  await status(post('/api/guest-links',{table:'T8'},newCashier),409);
  const issue=async table=>(await (await status(post('/api/guest-links',{table},newCashier),201)).json());
  const old=await issue('T3');
  const fresh=await issue('T3');
  const guestToken=link=>new URL(link.url).hash.slice(1);
  const gm=link=>fetch(origin+'/api/guest-menu',{headers:{'X-Billon-Guest-Token':guestToken(link)}});
  const guestPost=(link,lines,site=origin)=>fetch(origin+'/api/guest-order',{
    method:'POST', headers: {'X-Billon-Guest-Token':guestToken(link),'Content-Type':'application/json',Origin:site},
    body:JSON.stringify({lines}),
  });
  await status(gm(old),410);
  await status(get('/api/guest-menu'),410);
  assert.equal(new URL(fresh.url).pathname,'/guest.html');
  assert.ok(new Date(fresh.expiresAt).getTime()-Date.now()>29*60*1000);
  const menu=(await (await status(gm(fresh),200)).json()).items;
  assert.deepEqual(menu.find(i=>i.id==='margherita'),{id:'margherita',name:'Margherita',price:32500});
  const cart=[{id:'margherita',qty:2,price:1}];
  await status(guestPost(fresh,cart,'https://unrelated.example'),403);
  await status(guestPost(fresh,[...cart,{id:'not-found',qty:1}]),422);
  let managerState=(await (await get('/api/state',newManager)).json()).state;
  assert.equal(managerState.orders.some(order=>order.table==='T3'),false);
  const concurrentGuest=await Promise.all([guestPost(fresh,cart),guestPost(fresh,cart)]);
  assert.deepEqual(concurrentGuest.map(r=>r.status),[201,201]);
  const receipts=await Promise.all(concurrentGuest.map(r=>r.json()));
  assert.deepEqual(receipts[0],receipts[1]);
  const guestId=receipts[0].orderId;
  assert.equal((await (await gm(fresh)).json()).orderId,guestId);
  await status(guestPost(fresh,[{id:'margherita',qty:1}]),409);
  managerState=(await (await get('/api/state',newManager)).json()).state;
  const guestOrders=managerState.orders.filter(order=>order.table==='T3');
  assert.equal(guestOrders.length,1);
  assert.equal(guestOrders[0].status,'Draft');
  assert.equal(guestOrders[0].guestRequested,true);
  assert.equal(guestOrders[0].tickets,undefined);
  assert.equal(guestOrders[0].lines[0].price,32500);
  assert.equal(guestOrders[0].lines[0].qty,2);
  assert.equal(managerState.stock.find(row=>row.id==='flour').qty,8280);
  assert.equal((await (await get('/api/state',newKitchen)).json()).state.orders.some(order=>order.id===guestId),false);
  const race=await issue('T6');
  await status(cmd(newCashier,'order',{source:'Dine-in',table:'T6'}),200);
  await status(guestPost(race,cart),409);
  assert.match(await (await status(get('/guest.html'),200)).text(),/Table ordering/);
  assert.match((await status(get('/guest.js'),200)).headers.get('content-type'),/^text\/javascript/);
  const expired=await issue('T4');
  await stop();
  const checkDb = new DatabaseSync(db);
  const linkRow=checkDb.prepare('SELECT token_hash FROM guest_links WHERE table_id = ?').get('T4');
  assert.equal(linkRow.token_hash,createHash('sha256').update(guestToken(expired)).digest('hex'));
  checkDb.prepare('UPDATE guest_links SET expires = ? WHERE table_id = ?').run(Date.now()-1000,'T4');
  checkDb.close();
  await start();
  await status(gm(expired),410);
  await status(guestPost(expired,cart),410);
  await status(guestPost(fresh,cart),201);
  assert.equal((await (await gm(fresh)).json()).orderId,guestId);
  console.log('PASS guest ordering: staff-only protected link, expiry window/replacement, token checks, current prices, rollback, replay, no tickets or stock movement, occupied-table race, assets.');
  console.log('PASS local server integration: newest state across roles, 403 boundaries, CSRF, idempotency conflict, concurrent writes and retry, audit/export, SQLite persistence and dedup across restart, logout/session revocation, JavaScript MIME.');
} finally {
  await stop();
  await rm(dir,{recursive:true,force:true});
}
