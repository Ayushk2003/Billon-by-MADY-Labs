import {initial,storeKey,total,committed,billTotals,canEditOrder,hasUnsentLines} from './model.mjs';
import {applyCommand,allowed} from './commands.mjs';
import {renderOperations} from './operations-ui.mjs';
import {addOutlet,renderGroup} from './group-reports.mjs';

const root=document.querySelector('#app-view');
const notice=document.querySelector('#notice');
const money=new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',maximumFractionDigits:2});
const tables=Array.from({length:8},(_,i)=>'T'+(i+1));
const operations=['purchases','cash','reconciliation','customers'];
const allPages=['service','kitchen','stock','insights','orders','menu','team','activity','group','payments',...operations];
const nav=document.querySelector('.workspace-nav');
const mode=document.querySelector('.demo-badge');
const retry=document.querySelector('#retry-action');
let shared=false;
let role='manager';
let username='';
let auditEntries=[];
const groupReports=new Map();
let reportDate='';
let guestLink=null;
let revision=0;
let busy=false;
let pendingCommand=null;
const can=(type)=>allowed(role,type);
const pages=()=>role==='kitchen'?['kitchen']:role==='cashier'?['service','orders','cash']:allPages.filter(name=>name!=='activity'||shared);
const paymentLines=o=>o.payments||[{tender:o.tender,amount:total(o)}];
let selected=null;
let query='';
let stationFilter='';
let spatialFloor=!matchMedia('(prefers-reduced-motion: reduce)').matches;
let smoothCleanup;
let smoothModule;
let db;
const cash=(value)=>money.format(value/100);
const esc=(value)=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const orderName=(o)=>'B-'+String(o.id).padStart(4,'0');
const page=()=>pages().includes(location.hash.slice(1))?location.hash.slice(1):pages()[0];
const timestamp=()=>new Date().toISOString();
const time=(value)=>new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'}).format(new Date(value));
const read=()=>JSON.parse(localStorage.getItem(storeKey)||'null')||structuredClone(initial);
const report=(text,error=false)=>{notice.textContent=text;notice.classList.toggle('error',error);};
const badge=(value)=>'<span class="badge">'+esc(value)+'</span>';
const empty=(message)=>'<p class="empty">'+esc(message)+'</p>';
const head=(title,subtitle)=>'<header class="page-head"><h1>'+title+'</h1><p class="muted">'+subtitle+'</p></header>';
const table=(headers,rows)=>'<div class="table-wrap"><table><thead><tr>'+headers.map(h=>'<th scope="col">'+h+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';

async function api(path,body) {
  const response=await fetch('/api/'+path,{cache:'no-store',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const data=await response.json();
  if(!response.ok) throw Object.assign(Error(data.error||'The outlet server is unavailable.'),{status:response.status});
  return data;
}

async function update(type,payload,message,replaying=false) {
  if(busy) return;
  if(pendingCommand&&!replaying) {
    report('Resolve the previous action before making another change.',true);
    retry.focus();
    return;
  }
  const focused=root.contains(document.activeElement);
  let result;
  const action=()=>{
    const next=read();
    result=applyCommand(next,type,payload,timestamp());
    localStorage.setItem(storeKey,JSON.stringify(next));
    db=next;
  };
  try {
    busy=true;
    revision++;
    if(shared) {
      const envelope=replaying?pendingCommand.envelope:{
        type,payload,idempotencyKey:crypto.randomUUID?.()||Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join(''),
      };
      pendingCommand={envelope,message};
      const response=await api('commands',envelope);
      clearPendingCommand();
      db=response.state;
      connection('Outlet connected');
      result=response.result;
    } else if(navigator.locks) await navigator.locks.request(storeKey,action);
    else action();
    if(type==='order') selected=result;
    report(message);
    render();
    if(focused) root.focus();
  } catch(error) {
    if(shared&&pendingCommand&&(!error.status||error.status>=500)) {
      connection('Action awaiting confirmation','uncertain');
      report('Billon could not confirm the action. Resolve it using Retry action.',true);
      retry.hidden=false;
      retry.focus();
    } else {
      clearPendingCommand();
      if(shared&&error.status===401) showLogin();
      report(error.message,true);
    }
  } finally {busy=false;}
}

function connection(message,state='online') {
  const status=document.querySelector('#connection-state');
  if(!status) return;
  status.hidden=false;
  if(status.textContent!==message) status.textContent=message;
  status.dataset.state=state;
}

function clearPendingCommand() {
  pendingCommand=null;
  retry.hidden=true;
}

retry.addEventListener('click',()=>{
  if(!pendingCommand) return;
  const {envelope,message}=pendingCommand;
  update(envelope.type,envelope.payload,message,true);
});

function service() {
  const active=db.orders.filter(o=>!['Paid','Cancelled','Refunded'].includes(o.status));
  const current=db.orders.find(o=>o.id===selected);
  const open=db.orders.filter(o=>canEditOrder(o)||committed(o)).sort((a,b)=>Number(Boolean(b.guestRequested&&b.status==='Draft'))-Number(Boolean(a.guestRequested&&a.status==='Draft'))).map(o=>`<button class="secondary" data-action="select" data-id="${o.id}" aria-pressed="${o.id===selected}">${orderName(o)} · ${esc(o.table||o.source)} · ${o.guestRequested&&o.status==='Draft'?'Guest request':o.status==='Paid'?'Paid · kitchen active':o.status}</button>`).join('');
  const floor=tables.map(name=>{
    const order=active.find(o=>o.source==='Dine-in'&&o.table===name);
    return `<button class="secondary floor-tile" data-action="${order?'select':'table'}" data-id="${order?.id||name}" aria-pressed="${Boolean(order&&order.id===selected)}" data-occupied="${Boolean(order)}"><strong>${name}</strong><span class="table-state">${order?esc(order.status):'Available'}</span></button>`;
  }).join('');
  const inKitchen=db.orders.filter(committed).flatMap(o=>o.tickets).filter(t=>t.status!=='Ready').length;
  const readyToPay=active.filter(o=>o.tickets?.length&&!hasUnsentLines(o)).length;
  return head('Service','Manage tables, kitchen handoffs and bills from the counter.')+
    `<div class="service-tools" aria-label="Current service"><span>${active.length} open orders</span><span>${inKitchen} kitchen tickets in progress</span><span>${readyToPay} bills ready to pay</span></div>
    <div class="service-desk"><div class="service-main stack"><section class="panel stack floor-panel"><div class="floor-heading"><div><h2>Floor plan</h2><p>${active.filter(o=>o.source==='Dine-in').length} of ${tables.length} tables open</p></div><div class="floor-modes" data-smooth-controls aria-label="Floor view"><button class="secondary floor-view" data-action="floor-view" data-mode="flat" aria-pressed="${!spatialFloor}">Flat</button><button class="secondary floor-view" data-action="floor-view" data-mode="spatial" aria-pressed="${spatialFloor}">3D view</button></div></div>
    <div id="billon-floor-panel" class="floor-stage ${spatialFloor?'is-spatial':''}"><div class="floor ${spatialFloor?'floor-spatial':''}">${floor}</div></div>
    <details class="service-options"><summary>Takeaway or online order</summary><form class="row" data-form="order"><label>Order channel <select name="source"><option>Takeaway</option><option>Online</option></select></label><label>Online reference <input name="reference" maxlength="60" placeholder="Required for online orders"></label><button>Open order</button></form></details>
    ${open?'<div class="row">'+open+'</div>':''}
    ${shared&&tables.some(name=>!active.some(o=>o.table===name))?`<details ${guestLink?'open':''}><summary>Guest ordering link</summary>
      <form class="row" data-form="guest-link"><label>Available table <select name="table">${tables.filter(name=>!active.some(o=>o.table===name)).map(name=>`<option>${name}</option>`).join('')}</select></label><button class="secondary">Create guest link</button></form>
      ${guestLink?`<p>Share this one-time link for ${esc(guestLink.table)}. It expires at ${time(guestLink.expiresAt)}.</p><canvas id="guest-qr" role="img" aria-label="Guest menu QR code for ${esc(guestLink.table)}"></canvas><p><a href="${esc(guestLink.url)}" target="_blank" rel="noopener noreferrer">Open guest menu</a></p><label>Share link <input readonly value="${esc(guestLink.url)}"></label>`:''}
    </details>`:''}</section>
    <section class="panel stack"><h2>Menu</h2>
    <label>Find an item <input type="search" id="menu-search" value="${esc(query)}" placeholder="Search dishes and drinks"></label>
    <div class="tiles menu-catalog" id="menu-results">${menuTiles(current)}</div></section></div>
    <section class="panel stack service-bill">${current?orderPanel(current):'<h2>Current order</h2>'+empty('Open a table or select an order to get started.')}</section></div>`;
}

function menuTiles(current) {
  const results=db.menu.filter(item=>item.active&&item.name.toLowerCase().includes(query.toLowerCase()));
  return results.map(item=>`<button class="product" data-action="add" data-id="${esc(item.id)}" ${current&&canEditOrder(current)?'':'disabled'}><span class="muted">${esc(item.station)}</span><strong>${esc(item.name)}</strong><span class="amount">${cash(item.price)}</span></button>`).join('')||empty('No available items match your search.');
}

function orderPanel(o) {
  const draft=o.status==='Draft';
  const kitchenStatus=o.tickets?.length?(o.tickets.every(ticket=>ticket.status==='Ready')?'Ready':'In progress'):'Not sent';
  const pending=['Queued','Preparing','Ready'].includes(o.status);
  const unsent=hasUnsentLines(o);
  const amounts=billTotals(o);
  const draftTables=db.orders.filter(other=>other.id!==o.id&&other.source==='Dine-in'&&other.status==='Draft');
  const tenderOptions='<option>Cash</option><option>Card</option><option>UPI</option>';
  const lines=o.lines.map(line=>`<div class="order-line"><div><strong>${esc(line.name)}</strong><br><span class="muted">${line.qty} × ${cash(line.price)}</span></div>
    <span>${cash(line.qty*line.price)}</span>
    ${canEditOrder(o)&&(line.sentQty??(o.tickets?.length?line.qty:0))<line.qty?`<button class="secondary" data-action="remove" data-id="${esc(line.id)}" aria-label="Remove one ${esc(line.name)}">−</button>`:''}</div>`).join('');
  return `<div class="toolbar"><h2 tabindex="-1">${orderName(o)} · ${esc(o.table||o.source)}</h2>${badge(o.status)}</div>
    <div class="row"><span>Kitchen ${esc(kitchenStatus)}</span><span>Bill ${o.paid?(o.refunded?'Refunded':'Recorded'):'Unpaid'}</span></div>
    ${draft&&o.guestRequested?'<p class="muted">Review this guest request before sending it to the kitchen.</p>':''}
    ${lines||empty('Add items from the menu.')}
    ${amounts.discount||amounts.tax?`<div class="toolbar"><span>Subtotal ${cash(amounts.subtotal)}</span><span>Discount ${cash(amounts.discount)}</span><span>Tax ${cash(amounts.tax)}</span></div>`:''}
    <div class="toolbar order-total"><strong>Total</strong><strong>${cash(amounts.total)}</strong></div>
    ${canEditOrder(o)?`<div class="row"><button data-action="send" ${unsent?'':'disabled'}>${draft?'Send to kitchen':'Send new items'}</button>${draft?'<button class="secondary danger" data-action="cancel">Cancel draft</button>':''}</div>`:''}
    ${draft&&o.source==='Dine-in'&&draftTables.length?`<form class="row" data-form="merge"><label>Merge draft table <select name="from">${draftTables.map(row=>`<option value="${row.id}">${esc(row.table)}</option>`).join('')}</select></label><button class="secondary">Merge into ${esc(o.table)}</button></form>`:''}
    ${(draft||pending)&&o.lines.length?`<details><summary>Tax and discount</summary><form class="row" data-form="bill"><label>Tax % <input name="tax" type="number" min="0" max="100" step=".01" value="${(o.taxRate||0)/100}"></label><label>Discount type <select name="discountType"><option value="fixed">₹ off</option><option value="percent" ${o.discount?.type==='percent'?'selected':''}>% off</option></select></label><label>Discount <input name="discount" type="number" min="0" step=".01" value="${(o.discount?.value||0)/100}"></label><button class="secondary">Update bill</button></form></details>`:''}
    ${pending&&!unsent?`<form class="stack" data-form="payment"><input type="hidden" name="expectedTotal" value="${amounts.total}"><div class="row"><label>Payment method <select name="tender">${tenderOptions}</select></label><label>Card or UPI reference <input name="reference" maxlength="64" autocomplete="off" disabled></label><button>Record payment</button></div><details><summary>Split payment</summary><div class="row"><label>Second method <select name="secondTender"><option>UPI</option><option>Card</option><option>Cash</option></select></label><label>Second amount ₹ <input name="secondAmount" type="number" min=".01" step=".01"></label><label>Second card or UPI reference <input name="secondReference" maxlength="64" autocomplete="off"></label></div></details></form><p class="muted">Collect funds separately, then record the tender here.</p>`:''}
    ${pending&&can('void')?`<details><summary>Void order</summary><form class="row" data-form="void"><label>Reason <input name="reason" required maxlength="160"></label><button class="secondary danger">Void order</button></form></details>`:''}
    ${o.status==='Paid'?`<p>Paid via ${esc(paymentLines(o).map(line=>line.tender).join(' + '))}</p><button class="secondary" data-action="receipt" data-id="${o.id}">Print receipt</button>`:''}`;

}

function kitchen() {
  const tickets=db.orders.filter(committed).flatMap(o=>o.tickets.map((ticket,index)=>({o,ticket,index})))
    .sort((a,b)=>(a.ticket.sent||a.o.sent).localeCompare(b.ticket.sent||b.o.sent));
  const stations=[...new Set(tickets.map(({ticket})=>ticket.station))].sort();
  if(stationFilter&&!stations.includes(stationFilter)) stationFilter='';
  const shown=tickets.filter(({ticket})=>!stationFilter||ticket.station===stationFilter);
  const lane=(status,label)=>{
    const entries=shown.filter(({ticket})=>ticket.status===status);
    return `<section class="kitchen-lane"><h2>${label} <span class="muted">(${entries.length})</span></h2>${entries.map(({o,ticket,index})=>
      `<article class="panel stack"><div class="toolbar"><h3>${esc(o.table||o.source)} · ${esc(ticket.station)}</h3></div>
      <p class="muted">${orderName(o)} · ${time(ticket.sent||o.sent)}</p>
      <ul>${(ticket.lines||o.lines.filter(line=>line.station===ticket.station)).map(line=>`<li>${line.qty} × ${esc(line.name)}</li>`).join('')}</ul>
      <div class="row">${status!=='Ready'?`<button data-action="ticket" data-id="${o.id}" data-index="${index}">${status==='Queued'?'Start preparing':'Mark ready'}</button>`:''}
      <button class="secondary" data-action="kot" data-id="${o.id}" data-index="${index}">Print ticket</button></div></article>`).join('')||empty('No tickets here.')}</section>`;
  };
  return head('Kitchen','Work oldest tickets first or focus on one station.')+
    `<label class="station-filter">Station <select id="station-filter"><option value="">All stations</option>${stations.map(station=>`<option ${station===stationFilter?'selected':''}>${esc(station)}</option>`).join('')}</select></label>
    <div class="kitchen-board">${lane('Queued','Waiting')}${lane('Preparing','Preparing')}${lane('Ready','Ready')}</div>`;
}

function payments() {
  const rows=db.orders.filter(o=>o.paid).slice().reverse().flatMap(o=>
    paymentLines(o).filter(line=>['Card','UPI'].includes(line.tender)).map(line=>[o,line]));
  const verified=rows.filter(([,line])=>line.verifiedAt).length;
  return head('Payment review','Match recorded Card and UPI tenders against the provider’s transaction records.')+
    `<div class="service-tools"><span>${rows.length-verified} to verify</span><span>${verified} verified by staff</span></div>
     <section class="panel stack payment-review"><h2>Recorded digital tenders</h2>
      <p class="muted">Verification records your check. Provider settlements and refunds are handled separately.</p>
      ${rows.length?table(['Order','Tender','Amount','Reference','Review'],rows.map(([o,line])=>[
        orderName(o)+(o.refunded?' · Refunded':''),line.tender,cash(line.amount),esc(line.reference)||'Missing',
        line.verifiedAt?esc(time(line.verifiedAt)):
        `<form class="row" data-form="pay-verify"><input type="hidden" name="orderId" value="${o.id}"><input type="hidden" name="tender" value="${line.tender}">
         <label>Provider reference <input required maxlength="64" name="reference" autocomplete="off"></label><button class="secondary">Verify</button></form>`
      ])):empty('No digital tenders recorded yet.')}</section>`;
}

function stock() {
  return head('Stock','Track ingredients and add received quantities. Stock is consumed when an order is sent.')+
    `<section class="panel stack"><h2>Ingredients</h2>${table(['Ingredient','On hand','Low threshold','Status'],db.stock.map(s=>[esc(s.name),s.qty+' '+esc(s.unit),s.low+' '+esc(s.unit),badge(s.qty<=s.low?'Low stock':'In stock')]))}
    <form class="row" data-form="restock"><label>Ingredient <select name="id">${db.stock.map(s=>`<option value="${s.id}">${esc(s.name)} (${esc(s.unit)})</option>`).join('')}</select></label>
    <label>Received quantity <input name="qty" type="number" min="1" max="1000000" required></label><button>Record stock received</button></form></section>`;
}

function menu() {
  return head('Menu','Manage ordering availability and pricing. Draft line prices are retained for existing orders.')+
    `<section class="panel stack"><h2>Menu items</h2>${table(['Item','Station','Price','Recipe','Availability'],db.menu.map(item=>[esc(item.name),esc(item.station),`<form class="row price-form" data-form="price"><input type="hidden" name="id" value="${item.id}"><label>₹ <input aria-label="Price for ${esc(item.name)}" name="price" type="number" step="0.01" min="1" max="100000" required value="${(item.price/100).toFixed(2)}"></label><button class="secondary">Save</button></form>`,Object.entries(item.recipe).map(([id,qty])=>{const s=db.stock.find(entry=>entry.id===id);return esc(s.name)+' '+qty+' '+esc(s.unit);}).join(', '),`<button class="secondary" data-action="toggle" data-id="${item.id}">${item.active?'Pause':'Resume'} ${esc(item.name)}</button>`]))}</section>`;
}

function insights() {
  const paid=db.orders.filter(o=>o.paid);
  const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'});
  const today=reportDate||day.format(new Date());
  const todayOrders=paid.filter(o=>day.format(new Date(o.paid))===today);
  const refunds=paid.filter(o=>o.refunded&&day.format(new Date(o.refunded))===today);
  const gross=todayOrders.reduce((sum,o)=>sum+total(o),0);
  const revenue=gross-refunds.reduce((sum,o)=>sum+total(o),0);
  const itemTotals=new Map();
  for(const order of todayOrders) {
    for(const line of order.lines) {
      const record=itemTotals.get(line.id)||{name:line.name,qty:0,amount:0};
      record.qty+=line.qty;
      record.amount+=line.qty*line.price;
      itemTotals.set(line.id,record);
    }
  }
  return head('Insights','Review recorded sales and export paid orders for reconciliation.')+
    `<form class="panel row" data-form="report-date"><label>Business date (India) <input name="date" type="date" value="${today}" required></label><button class="secondary">View date</button></form>`+
    `<div class="tiles">${[['Net sales',cash(revenue)],['Paid orders',todayOrders.length],['Average bill',cash(todayOrders.length?gross/todayOrders.length:0)],['Low ingredients',db.stock.filter(s=>s.qty<=s.low).length]].map(([name,value])=>`<div class="panel stat"><span class="muted">${name}</span><strong>${value}</strong></div>`).join('')}</div>
    <section class="panel stack"><div class="toolbar"><h2>Payments by tender</h2><button class="secondary" data-action="csv" ${paid.length?'':'disabled'}>Export sales CSV</button></div>
    ${table(['Method','Orders','Amount'],['Cash','Card','UPI'].map(tender=>{const orders=todayOrders.filter(o=>paymentLines(o).some(line=>line.tender===tender));return [tender,orders.length,cash(orders.reduce((sum,o)=>sum+paymentLines(o).filter(line=>line.tender===tender).reduce((paid,line)=>paid+line.amount,0),0))];}))}</section>
    <section class="panel stack"><h2>Refunds</h2>${refunds.length?table(['Order','Amount','Reason'],refunds.map(o=>[orderName(o),cash(total(o)),esc(o.refundReason)])):empty('No refunds for this date.')}</section>
    <section class="panel stack"><h2>Items sold</h2>${itemTotals.size?table(['Item','Qty','Amount'],Array.from(itemTotals.values(),item=>[esc(item.name),item.qty,cash(item.amount)])):empty('No paid items for this date.')}</section>`;
}

function orders() {
  return head('Order history','Review orders across tables, takeaway, and manually entered online orders.')+
    `<section class="panel stack"><h2>All orders</h2>${db.orders.length?table(['Order','Channel','Reference','Opened','Status','Total','Receipt'],db.orders.slice().reverse().map(o=>[orderName(o),esc(o.table||o.source),esc(o.reference)||'—',time(o.created),badge(o.status),cash(total(o)),o.status==='Paid'?`<button class="secondary" data-action="receipt" data-id="${o.id}">Print ${orderName(o)}</button>${can('refund')?`<details><summary>Record refund</summary><form class="row" data-form="refund"><input type="hidden" name="orderId" value="${o.id}"><label>Reason <input name="reason" maxlength="160" required></label><button class="secondary danger">Record full refund</button></form></details>`:''}`:'—'])):empty('No orders yet.')}</section>`;
}

function team() {
  return head('Team','Keep a local team roster and track shift tasks.')+
    `<div class="split"><section class="panel stack"><h2>Staff roster</h2><form class="row" data-form="staff"><label>Name <input name="name" maxlength="60" required></label><label>Role <select name="role"><option>Service</option><option>Kitchen</option><option>Manager</option></select></label><button>Add staff</button></form>
    ${db.team.length?table(['Name','Role'],db.team.map(s=>[esc(s.name),esc(s.role)])):empty('No team members yet.')}</section>
    <section class="panel stack"><h2>Shift tasks</h2><form class="row" data-form="task"><label>Task <input name="name" maxlength="100" required></label><button>Add task</button></form>
    ${db.tasks.length?db.tasks.map((task,i)=>`<div class="toolbar"><span>${esc(task.name)} ${task.done?badge('Done'):''}</span><button class="secondary" data-action="task" data-id="${i}">${task.done?'Reopen':'Complete'}</button></div>`).join(''):empty('No shift tasks yet.')}</section></div>`;
}

function activity() {
  return head('Outlet activity','Review recent changes and download an outlet snapshot.')+
    `<section class="panel stack"><div class="row"><button data-action="audit">Refresh activity</button><a href="/api/backup">Download backup</a></div>${auditEntries.length?table(['Time','Staff','Role','Action'],auditEntries.map(row=>[time(row.at),esc(row.actor),esc(row.role),esc(row.action)])):empty('Refresh activity to load recent changes.')}</section>`;
}

function render() {
  unmountSmoothControls();
  const current=page();
  document.querySelectorAll('nav a[href^="#"]').forEach(a=>{
    if(a.hash==='#'+current) a.setAttribute('aria-current','page');
    else a.removeAttribute('aria-current');
  });
  nav.querySelectorAll('a[href^="#"]').forEach(a=>a.hidden=!pages().includes(a.hash.slice(1)));
  mode.textContent=shared?username+' · '+role:'Demo workspace';
  const ui={head,table,esc,cash,badge,empty};
  root.innerHTML=operations.includes(current)?renderOperations(current,db,ui):
    {service,kitchen,stock,insights,orders,menu,team,activity,payments,group:()=>renderGroup(groupReports,ui)}[current]();
  if(current==='service') mountFloorControls();
  if(current==='service'&&guestLink) renderGuestQr();
  if(current==='stock') root.insertAdjacentHTML('beforeend',`<section class="panel stack"><h2>Add ingredient</h2><form class="row" data-form="ingredient"><label>Name <input name="name" required maxlength="60"></label><label>Unit <input name="unit" required maxlength="12"></label><label>Initial quantity <input name="qty" type="number" min="0" required></label><label>Low threshold <input name="low" type="number" min="0" required></label><button>Add ingredient</button></form></section>`);
  if(current==='menu') root.insertAdjacentHTML('beforeend',`<section class="panel stack"><h2>Add menu item</h2><form class="stack" data-form="menu-add"><div class="row"><label>Name <input name="name" required maxlength="60"></label><label>Station <input name="station" required maxlength="32"></label><label>Price ₹ <input name="price" required type="number" min="1" step=".01"></label></div><details><summary>Ingredients per serving</summary><div class="row">${db.stock.map(item=>`<label>${esc(item.name)} (${esc(item.unit)}) <input name="recipe-${esc(item.id)}" type="number" min="0"></label>`).join('')}</div></details><div><button>Add item</button></div></form></section>`);
}

function unmountSmoothControls() {
  smoothCleanup?.();
  smoothCleanup=undefined;
}

async function mountFloorControls() {
  const controls=root.querySelector('[data-smooth-controls]');
  if(!controls) return;
  try {
    smoothModule??=import('./smooth-controls.mjs');
    const {mountSmoothControls}=await smoothModule;
    if(controls.isConnected) {
      smoothCleanup=mountSmoothControls(root);
      linkFloorPanel();
    }
  } catch {
    // The paired native buttons remain usable if the enhancement cannot load.
  }
}

function linkFloorPanel() {
  const tabs=root.querySelectorAll('[data-smooth-controls] [role="tab"]');
  const active=[...tabs].find(tab=>tab.getAttribute('aria-selected')==='true');
  const panel=root.querySelector('#billon-floor-panel');
  if(!active||!panel) return;
  for(const tab of tabs) tab.setAttribute('aria-controls',panel.id);
  panel.setAttribute('role','tabpanel');
  panel.setAttribute('aria-labelledby',active.id);
}

async function renderGuestQr() {
  const canvas=root.querySelector('#guest-qr');
  if(!canvas) return;
  const url=guestLink.url;
  try {
    const {default:qrcode}=await import('./qrcode.mjs');
    const qr=qrcode(0,'M');
    qr.addData(url);
    qr.make();
    const size=qr.getModuleCount(),scale=4,quiet=4;
    canvas.width=canvas.height=(size+2*quiet)*scale;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#fff';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.fillStyle='#141414';
    for(let y=0;y<size;y++) {
      for(let x=0;x<size;x++) {
        if(qr.isDark(y,x)) ctx.fillRect((x+quiet)*scale,(y+quiet)*scale,scale,scale);
      }
    }
  } catch {
    canvas.hidden=true;
  }
}

const locate=(state,id)=> {
  const order=state.orders.find(entry=>entry.id===Number(id));
  if(!order) throw Error('Open an order first.');
  return order;
};

function downloadSales() {
  const data=[['Order','Channel','Event','Recorded at','Tender','Amount INR','Tax INR','Discount INR']];
  for(const order of db.orders.filter(entry=>entry.paid)) {
    const bill=billTotals(order);
    const tender=paymentLines(order).map(line=>line.tender).join('+');
    data.push([orderName(order),order.source,'Sale',order.paid,tender,(bill.total/100).toFixed(2),(bill.tax/100).toFixed(2),(bill.discount/100).toFixed(2)]);
    if(order.refunded) data.push([orderName(order),order.source,'Refund',order.refunded,tender,(-bill.total/100).toFixed(2),(-bill.tax/100).toFixed(2),(-bill.discount/100).toFixed(2)]);
  }
  const blob=new Blob([data.map(row=>row.join(',')).join('\r\n')],{type:'text/csv'});
  const link=document.createElement('a');
  link.href=URL.createObjectURL(blob);
  link.download='billon-sales.csv';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}

function printDocument(html) {
  document.querySelector('#receipt')?.remove();
  const printed=document.createElement('section');
  printed.id='receipt';
  printed.innerHTML=html;
  document.body.append(printed);
  window.print();
  printed.remove();
}

function receipt(o) {
  const bill=billTotals(o);
  printDocument(`<h1>Billon</h1><p>${shared?'Receipt':'Sample receipt'} · ${orderName(o)} · ${time(o.paid)}</p>
    ${table(['Item','Qty','Amount'],o.lines.map(line=>[esc(line.name),line.qty,cash(line.price*line.qty)]))}
    <p>Subtotal ${cash(bill.subtotal)} · Discount ${cash(bill.discount)} · Tax ${cash(bill.tax)}</p>
    <p><strong>Total ${cash(bill.total)}</strong> · ${esc(paymentLines(o).map(line=>line.tender+' '+cash(line.amount)).join(' + '))}</p>`);
}

function printTicket(order,index) {
  const ticket=order.tickets[index];
  const lines=ticket.lines||order.lines.filter(line=>line.station===ticket.station);
  printDocument(`<h1>${orderName(order)} · ${esc(ticket.station)}</h1><p>${esc(order.table||order.source)} · ${time(ticket.sent||order.sent)}</p>
  ${table(['Item','Qty'],lines.map(line=>[esc(line.name),line.qty]))}`);
}

root.addEventListener('input',event=>{
  if(event.target.id==='menu-search'){
    query=event.target.value;
    document.querySelector('#menu-results').innerHTML=menuTiles(db.orders.find(o=>o.id===selected));
  }
});

root.addEventListener('click',event=>{
  const button=event.target.closest('button[data-action]');
  if(!button) return;
  const {action,id,index}=button.dataset;
  const current=selected;
  switch(action){
    case 'floor-view':
      spatialFloor=button.dataset.mode==='spatial';
      root.querySelector('.floor-stage').classList.toggle('is-spatial',spatialFloor);
      root.querySelector('.floor').classList.toggle('floor-spatial',spatialFloor);
      for(const mode of root.querySelectorAll('[data-action="floor-view"]')) {
        mode.setAttribute('aria-pressed',String(mode===button));
      }
      linkFloorPanel();
      break;
    case 'select':
      selected=Number(id);
      render();
      root.querySelector('.service-bill h2')?.focus();
      break;
    case 'table': update('order',{source:'Dine-in',table:id},'Table opened.'); break;
    case 'add':
    case 'remove':
      update('line',{orderId:current,id,delta:action==='add'?1:-1},'Order updated.')
        .then(()=>{if(!pendingCommand) Array.from(root.querySelectorAll('button[data-action]')).find(btn=>btn.dataset.id===id&&btn.dataset.action===action)?.focus();});
      break;
    case 'send': update('send',{orderId:current},'Order sent to the kitchen.'); break;
    case 'cancel': update('cancel',{orderId:current},'Draft cancelled.'); break;
    case 'ticket': update('ticket',{orderId:id,index},'Kitchen ticket updated.'); break;
    case 'toggle': update('toggle',{id},'Availability saved.'); break;
    case 'task': update('task-toggle',{id},'Shift task updated.'); break;
    case 'kot': printTicket(locate(db,id),Number(index)); break;
    case 'receipt':
      receipt(locate(db,id));
      break;
    case 'audit':
      api('audit').then(data=>{auditEntries=data.entries;render();root.focus();}).catch(error=>report(error.message,true));
      break;
    case 'csv':
      downloadSales();
      break;
  }
});

root.addEventListener('submit',async event=>{
  const form=event.target,type=form.dataset.form;
  if(!type) return;
  event.preventDefault();
  const data=Object.fromEntries(new FormData(form));
  if(type==='group') {
    const version=revision;
    try {
      if(data.file.size>500000) throw Error('Choose a Billon sales export under 500 KB.');
      const csv=await data.file.text();
      if(version!==revision||!db) return;
      addOutlet(groupReports,data.name,csv);
      report('Outlet export loaded.');render();root.focus();
    } catch(error) {report(error.message,true);}
    return;
  }
  if(type==='guest-link') {
    if(busy||pendingCommand) return;
    busy=true;
    try {guestLink=await api('guest-links',data);report('Guest link created.');render();root.focus();}
    catch(error) {if(error.status===401)showLogin();report(error.message,true);}
    finally {busy=false;}
    return;
  }
  if(type==='report-date') {reportDate=data.date;render();root.focus();return;}
  if(type==='login') {
    try {await api('login',data);await sync();document.querySelector('#logout').hidden=false;report('Signed in.');}
    catch(error) {report(error.message,true);}
    return;
  }
  update(type,{orderId:selected,...data},({
    order:'Order opened.',payment:'Payment recorded.',restock:'Stock received.',price:'Price saved.',
    'pay-verify':'Tender verified.',void:'Order voided.',refund:'Refund recorded.',bill:'Bill updated.',merge:'Draft tables merged.',
  })[type]||'Saved.');
});

function showLogin() {
  unmountSmoothControls();
  stationFilter='';
  const status=document.querySelector('#connection-state');
  if(status) status.hidden=true;
  clearPendingCommand();
  revision++;
  selected=null;
  auditEntries=[];
  groupReports.clear();
  guestLink=null;
  db=null;
  nav.hidden=true;
  mode.textContent='Outlet workspace';
  document.querySelector('#logout').hidden=true;
  root.innerHTML=head('Sign in','Use the staff account configured for this outlet.')+
    '<form class="panel stack" data-form="login"><label>Username <input name="username" autocomplete="username" required></label><label>Password <input type="password" name="password" autocomplete="current-password" required></label><div><button>Sign in</button></div></form>';
}

async function sync() {
  const version=revision;
  const response=await api('state');
  if(busy||version!==revision) return;
  const changed=JSON.stringify(db)!==JSON.stringify(response.state);
  connection('Outlet connected');
  role=response.role;
  username=response.username;
  nav.hidden=false;
  document.querySelector('#logout').hidden=false;
  if(changed) {db=response.state;render();}
}

document.querySelector('#logout').addEventListener('click',async()=>{
  if(busy) return;
  busy=true;
  revision++;
  try {await api('logout',{});showLogin();report('Signed out.');}
  catch(error) {report(error.message,true);}
  finally {busy=false;}
});
document.querySelector('a[href="#app-view"]').addEventListener('click',event=>{event.preventDefault();root.focus();});
root.addEventListener('change',event=>{
  const target=event.target;
  if(target.name==='tender'||target.name==='secondTender') {
    const input=target.form?.elements[target.name==='tender'?'reference':'secondReference'];
    if(input) {input.disabled=target.value==='Cash';if(input.disabled) input.value='';}
  }
  if(target.id!=='station-filter') return;
  stationFilter=event.target.value;
  render();
  root.querySelector('#station-filter').focus();
});
window.addEventListener('hashchange',()=>{if(db) render();root.focus();});
window.addEventListener('storage',event=>{if(!shared&&event.key===storeKey){db=read();render();}});

async function start() {
  shared=document.documentElement.hasAttribute('data-billon-shared');
  if(shared) {
    const info=await api('session').catch(()=>null);
    if(info?.role||info?.authenticated) await sync().catch(showLogin);
    else showLogin();
    setInterval(()=>{
      const editing=document.activeElement.closest('input,select,textarea,summary');
      if(db&&!busy&&!pendingCommand&&!editing) sync().catch(error=>{
        if(error.status===401) {showLogin();report('Your session has ended. Sign in again.',true);}
        else connection('Outlet unreachable · showing last update','offline');
      });
    },2400);
  } else {
    try {db=read();render();connection('Browser data','local');}
    catch {root.textContent='Billon could not read browser storage.';}
  }
}
start();
