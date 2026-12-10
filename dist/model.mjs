export const initial = {
  next: 1, orders: [], team: [], tasks: [],
  stock: [
    {id:'flour', name:'Pizza dough', unit:'g', qty:8500, low:1800},
    {id:'cheese', name:'Mozzarella', unit:'g', qty:4200, low:900},
    {id:'tomato', name:'Tomato sauce', unit:'g', qty:3200, low:650},
    {id:'coffee', name:'Coffee beans', unit:'g', qty:1700, low:400},
    {id:'milk', name:'Milk', unit:'ml', qty:5200, low:1200},
    {id:'lemon', name:'Lemon', unit:'g', qty:500, low:600},
  ],
  menu: [
    {id:'margherita', name:'Margherita', station:'Kitchen', price:32500, recipe:{flour:220,cheese:90,tomato:75}, active:true},
    {id:'cheese-pizza', name:'Double Cheese', station:'Kitchen', price:39500, recipe:{flour:220,cheese:160,tomato:75}, active:true},
    {id:'flatbread', name:'Tomato Flatbread', station:'Kitchen', price:24500, recipe:{flour:160,tomato:130}, active:true},
    {id:'espresso', name:'Espresso', station:'Bar', price:12500, recipe:{coffee:18}, active:true},
    {id:'latte', name:'Iced Latte', station:'Bar', price:18500, recipe:{coffee:18,milk:180}, active:true},
    {id:'lemonade', name:'Fresh Lemonade', station:'Bar', price:15500, recipe:{lemon:40}, active:true},
  ],
};
export const storeKey = 'billon-v1';
const tenders = ['Cash', 'Card', 'UPI'];
export const subtotal = (order) => order.lines.reduce((sum,line)=>sum+line.qty*line.price,0);
const percentage = (amount, rate) => Math.round(amount * rate / 10000);
export function billTotals(order) {
  const amount = subtotal(order);
  const discount = order.discount?.type === 'percent' ? percentage(amount, order.discount.value)
    : Math.min(amount, order.discount?.value ?? 0);
  const tax = percentage(amount - discount, order.taxRate ?? 0);
  return {subtotal:amount, discount, tax, total:amount - discount + tax};
}
export const total = (order) => billTotals(order).total;
export const canEditOrder = (order) => ['Draft', 'Queued', 'Preparing', 'Ready'].includes(order.status);
const sentQuantity = (order, line) => line.sentQty ?? (order.tickets?.length ? line.qty : 0);
export const hasUnsentLines = (order) => order.lines.some(line=>line.qty > sentQuantity(order, line));
export const committed = (order) => Boolean(order.tickets?.length) && (
  canEditOrder(order) || (order.status === 'Paid' && order.tickets.some(ticket=>ticket.status !== 'Ready'))
);

export function createOrder(db, source, table, reference, now) {
  if (source === 'Online' && (!reference || db.orders.some(o=>o.reference.toLowerCase()===reference.toLowerCase()))) {
    throw Error('Enter a unique online order reference.');
  }
  if(source==='Dine-in' && db.orders.some(o=>o.source===source && o.table===table && canEditOrder(o))) {
    throw Error('This table already has an open order.');
  }
  const order={id:db.next++,source,table,reference,created:now,status:'Draft',lines:[]};
  db.orders.push(order);
  return order;
}

export function changeLine(order, item, delta) {
  if(!canEditOrder(order)) throw Error('This order is closed.');
  if(delta!==1 && delta!==-1) throw Error('Change one item at a time.');
  const line=order.lines.find(entry=>entry.id===item.id);
  if(delta>0 && !item.active) throw Error('This item is paused.');
  if(line) {
    if(line.qty+delta>99) throw Error('Limit is 99 per item.');
    const sent=sentQuantity(order,line);
    if(line.qty+delta<sent) throw Error('Only unsent items can be removed.');
    line.sentQty=sent;
    line.qty+=delta;
    if(!line.qty) order.lines=order.lines.filter(entry=>entry!==line);
  } else if(delta>0) {
    order.lines.push({...item,recipe:{...item.recipe},qty:1,sentQty:0});
  } else {
    throw Error('This item is missing from the order.');
  }
}

function consumption(lines) {
  const amounts=Object.create(null);
  for(const line of lines) {
    for(const [id,qty] of Object.entries(line.recipe)) amounts[id]=(amounts[id]||0)+qty*line.qty;
  }
  return amounts;
}

export function sendOrder(db, order, now) {
  if(!canEditOrder(order) || !hasUnsentLines(order)) throw Error('Add unsent items to an open order first.');
  const lines=order.lines.map(line=>({...line,recipe:{...line.recipe},qty:line.qty-sentQuantity(order,line)})).filter(line=>line.qty>0);
  const demand=consumption(lines);
  for(const [id,qty] of Object.entries(demand)) {
    const item=db.stock.find(stock=>stock.id===id);
    if(!item) throw Error('A recipe contains an unavailable ingredient.');
    if(qty>item.qty) throw Error('Insufficient stock of '+item.name+'.');
  }
  for(const item of db.stock) item.qty-=demand[item.id]||0;
  order.tickets??=[];
  // Legacy tickets used live order lines. Snapshot the quantities from those
  // tickets before appending a new round to the same station.
  for(const ticket of order.tickets) {
    ticket.lines??=order.lines.filter(line=>line.station===ticket.station)
      .map(line=>({...line,recipe:{...line.recipe},qty:sentQuantity(order,line)})).filter(line=>line.qty>0);
  }
  for(const station of new Set(lines.map(line=>line.station))) {
    order.tickets.push({station,status:'Queued',sent:now,lines:lines.filter(line=>line.station===station)});
  }
  for(const line of order.lines) line.sentQty=line.qty;
  order.status=order.tickets.every(ticket=>ticket.status==='Queued')?'Queued':'Preparing';
  order.sent??=now;
}

export function moveTicket(order, index) {
  const ticket=order.tickets?.[index];
  if(!ticket || !committed(order) || ticket.status==='Ready') throw Error('This ticket is closed.');
  ticket.status=ticket.status==='Queued'?'Preparing':'Ready';
  if(order.status!=='Paid') order.status=order.tickets.every(t=>t.status==='Ready')?'Ready':'Preparing';
}

export function configureBill(order, {discount=null,taxRate=0}) {
  if(!canEditOrder(order)) throw Error('This bill is closed.');
  if(!Number.isSafeInteger(taxRate) || taxRate<0 || taxRate>10000) throw Error('Enter a tax rate from 0% to 100%.');
  if(discount!==null && (!['fixed','percent'].includes(discount.type) ||
    !Number.isSafeInteger(discount.value) || discount.value<0 ||
    (discount.type==='percent' && discount.value>10000))) throw Error('Enter a valid discount.');
  order.discount=discount?{type:discount.type,value:discount.value}:null;
  order.taxRate=taxRate;
}

export function paymentReference(tender, value) {
  if(value===undefined || (typeof value==='string' && !value.trim())) return '';
  if(!['Card','UPI'].includes(tender) || typeof value!=='string' ||
    !/^[A-Za-z0-9._:/-]{1,64}$/.test(value.trim())) {
    throw Error('Enter a valid card or UPI transaction reference of up to 64 characters.');
  }
  return value.trim().toUpperCase();
}

export function requireUniqueReference(db, tender, reference) {
  if(reference && db.orders.some(order=>order.payments?.some(payment=>
    payment.tender===tender && payment.reference===reference
  ))) throw Error('This transaction reference is already recorded for that payment method.');
}

export function verifyPayment(db, order, tender, value, now) {
  const reference=paymentReference(tender,value);
  if(!reference || !order.paid || !['Paid','Refunded'].includes(order.status)) {
    throw Error('Choose a settled digital payment and enter its transaction reference.');
  }
  const payments=order.payments || [{tender:order.tender,amount:total(order)}];
  const sameTender=payments.filter(entry=>entry.tender===tender);
  const unreferenced=sameTender.filter(entry=>!entry.reference);
  const payment=sameTender.find(entry=>entry.reference===reference) ||
    (unreferenced.length===1 ? unreferenced[0] : null);
  if(!payment) throw Error('No matching digital payment was recorded on this order.');
  if(!payment.reference) {
    requireUniqueReference(db,tender,reference);
    payment.reference=reference;
  }
  payment.verifiedAt??=now;
  order.payments=payments;
}

export function settle(order, tenderOrArray, now, reference) {
  if(!canEditOrder(order) || !order.tickets?.length || hasUnsentLines(order)) {
    throw Error('Send all items to the kitchen before settling.');
  }
  const amount=total(order);
  const split=Array.isArray(tenderOrArray);
  const payments=split?tenderOrArray:[{tender:tenderOrArray,amount,reference}];
  if(!payments.length || payments.length>10 || payments.some(entry=>!entry || !tenders.includes(entry.tender) ||
    !Number.isSafeInteger(entry.amount) || entry.amount<(split?1:0) || entry.amount>amount)) {
    throw Error('Enter a valid payment method and amount.');
  }
  if(payments.reduce((sum,entry)=>sum+entry.amount,0)!==amount) throw Error('The payments must equal the bill total.');
  const recordedPayments=payments.map(({tender,amount,reference})=>{
    const normalized=paymentReference(tender,reference);
    return normalized ? {tender,amount,reference:normalized} : {tender,amount};
  });
  order.status='Paid';
  order.payments=recordedPayments;
  order.tender=payments.length>1?'Split':payments[0].tender;
  order.paid=now;
}

export function cancelDraft(order) {
  if(order.status!=='Draft') throw Error('Only drafts can be cancelled in this workspace.');
  order.status='Cancelled';
}

function requireReason(reason) {
  if(typeof reason!=='string' || !reason.trim() || reason.trim().length>200) {
    throw Error('Enter a reason of 1–200 characters.');
  }
  return reason.trim();
}

export function voidOrder(db, order, reason, now) {
  if(!canEditOrder(order)) throw Error('This order is closed.');
  const note=requireReason(reason);
  if(order.tickets?.length && order.tickets.every(ticket=>ticket.status==='Queued')) {
    const sent=order.lines.map(line=>({...line,qty:sentQuantity(order,line)}));
    const returned=consumption(sent);
    for(const item of db.stock) item.qty+=returned[item.id]||0;
  }
  order.status='Cancelled';
  order.voided=now;
  order.voidReason=note;
}

export function refundOrder(order, reason, now) {
  if(order.status!=='Paid') throw Error('Only paid orders can be refunded.');
  const note=requireReason(reason);
  order.status='Refunded';
  order.refunded=now;
  order.refundReason=note;
}
