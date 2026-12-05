import {total} from './model.mjs';

function label(value, field, limit=80) {
  if(typeof value!=='string' || !value.trim() || value.trim().length>limit) {
    throw Error(`Enter a valid ${field} (up to ${limit} characters).`);
  }
  return value.trim();
}

function paise(value, field, signed=false) {
  const text=typeof value==='string'?value.trim():'';
  if(!/^-?\d{1,7}(?:\.\d{1,2})?$/.test(text) || (!signed&&text.startsWith('-'))) {
    throw Error(`Enter ${field} in rupees, with up to two decimal places.`);
  }
  const [whole,fraction='']=text.replace('-','').split('.');
  const amount=Number(whole)*100+Number(fraction.padEnd(2,'0'));
  return text.startsWith('-')?-amount:amount;
}

function positiveInteger(value, field) {
  if(typeof value!=='string'||!/^\d{1,7}$/.test(value)||Number(value)<1||Number(value)>1000000) {
    throw Error(`Enter a whole ${field} between 1 and 1,000,000.`);
  }
  return Number(value);
}

function match(entries,id,message) {
  const entry=entries.find(row=>String(row.id)===id);
  if(!entry) throw Error(message);
  return entry;
}

function cashBalance(db) {
  return db.orders.reduce((sum, order)=>{
    if(!order.paid || order.status==='Refunded') return sum;
    const payments=order.payments||[{tender:order.tender,amount:total(order)}];
    return sum+payments.filter(line=>line.tender==='Cash').reduce((amount,line)=>amount+line.amount,0);
  },0);
}

export function currentShift(db) {
  const shift=db.shifts?.at(-1);
  if(!shift || shift.closed) return null;
  return {...shift,expected:shift.opening+cashBalance(db)-shift.cashAtOpen};
}

function csvFields(line) {
  const parts=line.match(/(?:^|,)(?:"((?:[^"]|"")*)"|([^",]*))(?=,|$)/g);
  if(!parts || parts.join('')!==line) throw Error('Use comma-separated fields. Quoted multiline fields are unavailable.');
  return parts.map((part,i)=>{
    const text=i?part.slice(1):part;
    return text.startsWith('"')?text.slice(1,-1).replaceAll('""','"'):text.trim();
  });
}

function indiaDate(value) {
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw Error('Enter a valid payout date range.');
  const date=new Date(value+'T00:00:00Z');
  if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==value) throw Error('Enter a valid payout date range.');
  return date.getTime()-330*60*1000;
}

function reconcile(db,{csv,fromDate,toDate},now) {
  if(typeof csv!=='string'||csv.length>100000) throw Error('Use a payout file under 100 KB.');
  const lines=csv.replace(/^\uFEFF/,'').trim().split(/\r?\n/).filter(line=>line.trim());
  const headers=csvFields(lines.shift()||'').map(text=>text.toLowerCase());
  const hasCharges=headers.join(',')==='reference,amount,charges';
  if((!hasCharges&&headers.join(',')!=='reference,amount')||!lines.length||lines.length>500) {
    throw Error('Include reference,amount or reference,amount,charges and 1–500 payout rows.');
  }
  const orders=new Map(db.orders.filter(order=>order.source==='Online').map(order=>[order.reference.toLowerCase(),order]));
  const seen=new Set();
  const rows=lines.map(line=>{
    const fields=csvFields(line);
    if(fields.length!==headers.length) throw Error('Each payout row must match the header.');
    const reference=label(fields[0],'order reference',60);
    const key=reference.toLowerCase();
    if(seen.has(key)) throw Error(`Duplicate payout reference ${reference}.`);
    seen.add(key);
    const amount=paise(fields[1],'payout amount',true);
    const charges=hasCharges?paise(fields[2],'deductions',true):0;
    const order=orders.get(key);
    const expected=order?.status==='Paid'?total(order):null;
    const variance=expected===null?null:amount+charges-expected;
    return {reference,amount,charges,expected,variance,status:!order?'Unknown order':expected===null?'Order not settled':variance?'Mismatch':'Matched'};
  });
  if(fromDate||toDate) {
    const start=indiaDate(fromDate);
    const end=indiaDate(toDate)+24*60*60*1000;
    if(end<=start) throw Error('The end date must be on or after the start date.');
    for(const [key,order] of orders) {
      const paid=Date.parse(order.paid);
      if(!seen.has(key)&&order.status==='Paid'&&paid>=start&&paid<end) {
        rows.push({reference:order.reference,amount:null,charges:null,expected:total(order),variance:null,status:'Missing from statement'});
      }
    }
  }
  db.reconciliation={imported:now,rows,fromDate:fromDate||null,toDate:toDate||null};
}

export function applyOperation(db,type,payload,now) {
  switch(type) {
    case 'ops-vendor': {
      const name=label(payload.name,'vendor name');
      const vendors=db.vendors??=[];
      if(vendors.some(vendor=>vendor.name.toLowerCase()===name.toLowerCase())) throw Error('A vendor with that name already exists.');
      vendors.push({id:vendors.length+1,name});
      return null;
    }
    case 'ops-purchase': {
      const vendor=match(db.vendors||[],payload.vendor,'Choose a vendor.');
      const item=match(db.stock,payload.item,'Choose an ingredient.');
      const qty=positiveInteger(payload.qty,'quantity');
      const unitCost=paise(payload.unitCost,'unit cost');
      const purchases=db.purchases??=[];
      purchases.push({id:purchases.length+1,vendor:vendor.id,vendorName:vendor.name,item:item.id,itemName:item.name,unit:item.unit,qty,unitCost,created:now});
      return null;
    }
    case 'ops-receive': {
      const purchase=match(db.purchases||[],payload.id,'Purchase order not found.');
      if(purchase.received) throw Error('This purchase order has already been received.');
      const item=match(db.stock,purchase.item,'This ingredient is unavailable.');
      if(!Number.isSafeInteger(item.qty+purchase.qty)) throw Error('The resulting stock balance exceeds the supported range.');
      item.qty+=purchase.qty;
      purchase.received=now;
      return null;
    }
    case 'ops-shift-open': {
      if(currentShift(db)) throw Error('Close the open cash shift before opening another.');
      const opening=paise(payload.opening,'opening cash');
      const shifts=db.shifts??=[];
      shifts.push({opened:now,opening,cashAtOpen:cashBalance(db)});
      return null;
    }
    case 'ops-shift-close': {
      const shift=currentShift(db);
      if(!shift) throw Error('Open a cash shift first.');
      const counted=paise(payload.counted,'counted cash');
      Object.assign(db.shifts.at(-1),{counted,closed:now,expected:shift.expected,variance:counted-shift.expected});
      return null;
    }
    case 'ops-reconcile':
      reconcile(db,payload,now);
      return null;
    case 'ops-customer': {
      const name=label(payload.name,'customer name');
      const contact=label(payload.contact,'phone or email',120);
      if(!/^\+?[\d ()-]{7,24}$/.test(contact)&&!/^\S+@[^@\s]+\.\S+$/.test(contact)) throw Error('Enter a phone number or email address.');
      const key=contact.includes('@')?contact.toLowerCase():contact.replace(/\D/g,'');
      if(!contact.includes('@')&&key.length<7) throw Error('Enter a phone number with at least seven digits.');
      const customers=db.customers??=[];
      if(customers.some(customer=>customer.contactKey===key)) throw Error('That contact is already in the customer directory.');
      customers.push({id:customers.length+1,name,contact,contactKey:key,created:now});
      return null;
    }
    default:
      throw Error('Unknown operation.');
  }
}
