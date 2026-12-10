import assert from 'node:assert/strict';
import {allowed, applyCommand, projectState} from '../dist/commands.mjs';
import {initial} from '../dist/model.mjs';

const db=structuredClone(initial);
const now='2026-12-10T12:00:00.000Z';
const later='2026-12-10T13:00:00.000Z';
const command=(type,payload,at=now)=>applyCommand(db,type,payload,at);
function sentOrder() {
  const orderId=command('order',{source:'Takeaway'});
  command('line',{orderId,id:'latte',delta:1});
  command('send',{orderId});
  return db.orders.find(order=>order.id===orderId);
}

assert.equal(allowed('manager','pay-verify'),true);
assert.equal(allowed('cashier','pay-verify'),false);
assert.equal(allowed('kitchen','pay-verify'),false);

const first=sentOrder();
command('payment',{orderId:first.id,tender:'UPI',reference:'  bank-123 ',secondTender:'Cash',secondAmount:'20.25'});
assert.deepEqual(first.payments,[
  {tender:'UPI',amount:16475,reference:'BANK-123'},
  {tender:'Cash',amount:2025},
]);
assert.equal(projectState(db,'kitchen').orders[0].payments,undefined);

assert.throws(()=>command('pay-verify',{orderId:first.id,tender:'UPI',reference:'WRONG'}),/No matching/);
command('pay-verify',{orderId:first.id,tender:'UPI',reference:'bank-123'},later);
command('pay-verify',{orderId:first.id,tender:'UPI',reference:'bank-123'},'2026-12-10T14:00:00.000Z');
assert.equal(first.payments[0].verifiedAt,later);
command('refund',{orderId:first.id,reason:'Returned order'});
const next=sentOrder();
assert.throws(()=>command('payment',{orderId:next.id,tender:'UPI',reference:'bank-123'}),/already recorded/);
assert.equal(next.paid,undefined);
assert.throws(()=>command('payment',{orderId:next.id,tender:'Cash',expectedTotal:'19000'}),/bill changed/);
assert.equal(next.paid,undefined);
assert.throws(()=>command('payment',{orderId:next.id,tender:'Cash',reference:'CASH-1'}),/transaction reference/);
assert.throws(()=>command('payment',{orderId:next.id,tender:'Card',reference:'A'.repeat(65)}),/transaction reference/);
command('payment',{orderId:next.id,tender:'Card',reference:'BANK-123'});
assert.equal(next.payments[0].reference,'BANK-123');

const legacy=sentOrder();
command('payment',{orderId:legacy.id,tender:'UPI'});
delete legacy.payments;
assert.throws(()=>command('pay-verify',{orderId:legacy.id,tender:'UPI',reference:'BANK-123'}),/already recorded/);
assert.equal(legacy.payments,undefined);
command('pay-verify',{orderId:legacy.id,tender:'UPI',reference:'BANK-456'},later);
assert.deepEqual(legacy.payments,[{tender:'UPI',amount:18500,reference:'BANK-456',verifiedAt:later}]);

const split=sentOrder();
command('payment',{orderId:split.id,tender:'Cash',secondAmount:'85',secondTender:'UPI',secondReference:' SECOND:55 '});
assert.deepEqual(split.payments,[{tender:'Cash',amount:10000},{tender:'UPI',amount:8500,reference:'SECOND:55'}]);
console.log('PASS manual digital tender references, exact split amounts, legacy attachment, refund duplicate check and role limits.');
