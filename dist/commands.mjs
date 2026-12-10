import * as orders from './model.mjs';
import {applyOperation} from './operations.mjs';

const permissions = {
  cashier: ['order','line','send','payment','cancel','bill','merge','ops-shift-open','ops-shift-close'],
  kitchen: ['ticket'],
};
const types = new Set([
  ...Object.values(permissions).flat(),'void','refund','pay-verify','restock','price','toggle','staff','task','task-toggle',
  'ingredient','menu-add','ops-vendor','ops-purchase','ops-receive','ops-reconcile','ops-customer',
]);
export const allowed=(role,type)=>types.has(type)&&(role==='manager'||permissions[role]?.includes(type)===true);

const kitchenLine=({id,station,name,qty})=>({id,station,name,qty});

export function projectState(db,role) {
  if(role==='manager') return db;
  if(role==='cashier') {
    const {orders,menu,shifts}=db;
    return {orders,menu,stock:[],shifts};
  }
  return {
    menu:[],stock:[],
    orders:db.orders.filter(orders.committed).map(({id,table,source,status,sent,tickets,lines})=>({
      id,table,source,status,sent,lines:lines.map(kitchenLine),
      tickets:tickets.map(({station,status,sent,lines})=>({station,status,sent,lines:lines?.map(kitchenLine)})),
    })),
  };
}

const check=(condition,message)=>{if(!condition) throw Error(message);};
const find=(list,id,message)=>{const record=list.find(row=>String(row.id)===String(id));check(record,message);return record;};
const clean=(value,max)=>typeof value==='string'?value.trim().slice(0,max):'';
const integer=(value,min,max)=>{const n=Number(value);check(Number.isSafeInteger(n)&&n>=min&&n<=max,'Enter a valid quantity.');return n;};
const paise=(value,max=10000000)=>{
  const input=String(value??'');
  check(/^\d{1,8}(\.\d{1,2})?$/.test(input),'Enter a valid amount with up to two decimal places.');
  return integer(Math.round(Number(input)*100),0,max);
};

export function applyCommand(db,type,p,now) {
  check(types.has(type)&&p&&typeof p==='object'&&!Array.isArray(p),'Invalid action.');
  if(type.startsWith('ops-')) return applyOperation(db,type,p,now)??null;
  const current=()=>find(db.orders,p.orderId,'Open an order first.');
  const item=()=>find(db.menu,p.id,'Menu item not found.');
  switch(type) {
    case 'order': {
      check(['Dine-in','Takeaway','Online'].includes(p.source),'Choose an order channel.');
      const table=p.source==='Dine-in'?p.table:'';
      check(!table||/^T[1-8]$/.test(table),'Choose an available table.');
      check(p.source!=='Dine-in'||table,'Choose a table.');
      return orders.createOrder(db,p.source,table,p.source==='Online'?clean(p.reference,60):'',now).id;
    }
    case 'line': check(p.delta===1||p.delta===-1,'Invalid item quantity.'); orders.changeLine(current(),item(),p.delta); break;
    case 'send': orders.sendOrder(db,current(),now); break;
    case 'cancel': orders.cancelDraft(current()); break;
    case 'ticket': orders.moveTicket(current(),integer(p.index,0,10000)); break;
    case 'bill': {
      const value=paise(p.discount||'0');
      const type=p.discountType;
      check(type==='fixed'||type==='percent','Choose a discount type.');
      orders.configureBill(current(),{discount:value?{type,value}:null,taxRate:paise(p.tax||'0',10000)});
      break;
    }
    case 'payment': {
      const order=current();
      if(p.expectedTotal!==undefined) check(String(orders.total(order))===p.expectedTotal,'The bill changed. Refresh and confirm the new total before recording payment.');
      const reference=orders.paymentReference(p.tender,p.reference);
      orders.requireUniqueReference(db,p.tender,reference);
      if(p.secondAmount) {
        const amount=paise(p.secondAmount);
        check(amount>0&&amount<orders.total(order)&&p.tender!==p.secondTender,'Choose different tenders and enter a partial amount.');
        const secondReference=orders.paymentReference(p.secondTender,p.secondReference);
        orders.requireUniqueReference(db,p.secondTender,secondReference);
        orders.settle(order,[
          {tender:p.tender,amount:orders.total(order)-amount,reference},
          {tender:p.secondTender,amount,reference:secondReference},
        ],now);
      } else {
        check(!p.secondReference,'Enter a split amount before adding a second transaction reference.');
        orders.settle(order,p.tender,now,reference);
      }
      break;
    }
    case 'pay-verify': orders.verifyPayment(db,current(),p.tender,p.reference,now); break;
    case 'void': orders.voidOrder(db,current(),clean(p.reason,160),now); break;
    case 'refund': orders.refundOrder(current(),clean(p.reason,160),now); break;
    case 'merge': {
      const target=current();
      const source=find(db.orders,p.from,'Choose the table to merge.');
      check(target!==source&&target.source==='Dine-in'&&source.source==='Dine-in'&&target.status==='Draft'&&source.status==='Draft','Both tables must have open draft orders.');
      for(const line of source.lines){
        const match=target.lines.find(row=>row.id===line.id&&row.price===line.price);
        check(match||!target.lines.some(row=>row.id===line.id),'Matching items have different prices. Adjust them before merging.');
        if(match){check(match.qty+line.qty<=99,'Merged quantity would exceed 99.');match.qty+=line.qty;}
        else target.lines.push(structuredClone(line));
      }
      orders.cancelDraft(source);
      source.mergedInto=target.id;
      break;
    }
    case 'restock': find(db.stock,p.id,'Ingredient not found.').qty+=integer(p.qty,1,1000000); break;
    case 'price': {const price=paise(p.price);check(price>=100,'Minimum price is ₹1.');item().price=price;break;}
    case 'toggle': {const row=item();row.active=!row.active;break;}
    case 'staff': {
      const name=clean(p.name,60);
      check(name&&['Service','Kitchen','Manager'].includes(p.role),'Enter a name and select a role.');
      db.team.push({name,role:p.role});break;
    }
    case 'task': {const name=clean(p.name,100);check(name,'Enter a task name.');db.tasks.push({name,done:false});break;}
    case 'task-toggle': {const task=db.tasks[integer(p.id,0,db.tasks.length-1)]; task.done=!task.done;break;}
    case 'ingredient': {
      const name=clean(p.name,60),unit=clean(p.unit,12);
      check(name&&unit,'Enter an ingredient name and unit.');
      db.stock.push({id:'stock-'+(db.stock.length+1),name,unit,qty:integer(p.qty,0,1000000),low:integer(p.low,0,1000000)});
      break;
    }
    case 'menu-add': {
      const name=clean(p.name,60),station=clean(p.station,32),price=paise(p.price);
      check(name&&station&&price>=100,'Enter a name, station and price of at least ₹1.');
      const recipe={};
      for(const stock of db.stock){
        const qty=p['recipe-'+stock.id];
        if(qty) {const amount=integer(qty,0,1000000);if(amount)recipe[stock.id]=amount;}
      }
      db.menu.push({id:'menu-'+(db.menu.length+1),name,station,price,recipe,active:true});
      break;
    }
  }
  return null;
}
