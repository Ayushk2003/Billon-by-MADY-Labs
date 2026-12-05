import {currentShift} from './operations.mjs';

const date=(value)=>value?new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'}).format(new Date(value)):'—';

export function renderOperations(view,db,{head,table,esc,cash,badge,empty}) {
  switch(view) {
    case 'purchases': {
      const vendors=db.vendors||[];
      const purchases=db.purchases||[];
      return head('Purchases','Order ingredients from vendors and update stock when they arrive.')+
        `<div class="split"><section class="panel stack"><h2>New purchase order</h2>
        ${vendors.length?`<form class="row" data-form="ops-purchase">
        <label>Vendor <select name="vendor" required>${vendors.map(v=>`<option value="${v.id}">${esc(v.name)}</option>`).join('')}</select></label>
        <label>Ingredient <select name="item" required>${db.stock.map(s=>`<option value="${esc(s.id)}">${esc(s.name)} (${esc(s.unit)})</option>`).join('')}</select></label>
        <label>Quantity <input name="qty" type="number" min="1" max="1000000" required></label>
        <label>Cost per unit (₹) <input name="unitCost" type="number" min="0" max="9999999.99" step="0.01" required></label>
        <button>Create purchase order</button></form>`:empty('Add a vendor to create your first purchase order.')}</section>
        <section class="panel stack"><h2>Vendors</h2><form class="row" data-form="ops-vendor"><label>Vendor name <input name="name" maxlength="80" required></label><button>Add vendor</button></form>
        ${vendors.length?`<ul>${vendors.map(v=>`<li>${esc(v.name)}</li>`).join('')}</ul>`:empty('No vendors yet.')}</section></div>
        <section class="panel stack"><h2>Purchase history</h2>${purchases.length?table(['Order','Vendor','Ingredient','Quantity','Cost','Status'],purchases.slice().reverse().map(p=>[
          'PO-'+p.id,esc(p.vendorName),esc(p.itemName),`${p.qty} ${esc(p.unit)}`,cash(p.qty*p.unitCost),p.received?badge('Received'):`<form data-form="ops-receive"><input type="hidden" name="id" value="${p.id}"><button class="secondary" aria-label="Receive purchase order ${p.id}">Receive</button></form>`
        ])):empty('No purchase orders yet.')}</section>`;
    }
    case 'cash': {
      const open=currentShift(db);
      const closed=(db.shifts||[]).filter(shift=>shift.closed).reverse();
      return head('Cash shifts','Compare money in the drawer with recorded cash payments and refunds.')+
        `<section class="panel stack"><h2>${open?'Open shift':'Start a shift'}</h2>${open?
          `<p>Opened ${date(open.opened)} with <strong>${cash(open.opening)}</strong>. Expected cash: <strong>${cash(open.expected)}</strong>.</p>
          <form class="row" data-form="ops-shift-close"><label>Counted cash (₹) <input name="counted" type="number" min="0" max="9999999.99" step="0.01" required></label><button>Close shift</button></form>`:
          '<form class="row" data-form="ops-shift-open"><label>Opening cash (₹) <input name="opening" type="number" min="0" max="9999999.99" step="0.01" required></label><button>Open shift</button></form>'}</section>
        <section class="panel stack"><h2>Closed shifts</h2>${closed.length?table(['Opened','Closed','Expected','Counted','Variance'],closed.map(s=>[date(s.opened),date(s.closed),cash(s.expected),cash(s.counted),cash(s.variance)])):empty('No closed shifts yet.')}</section>`;
    }
    case 'reconciliation': {
      const report=db.reconciliation;
      return head('Payout reconciliation','Compare statement rows with settled online orders.')+
        `<section class="panel stack"><h2>Import payout CSV</h2>
        <p>Paste up to 500 rows with a <code>reference,amount,charges</code> header. Enter amounts in rupees. Include deductions in <code>charges</code> so net payout plus deductions can be compared with order total. Use <code>reference,amount</code> for gross payouts.</p>
        <form class="stack" data-form="ops-reconcile"><p class="muted">Set both dates to flag settled online orders missing from the statement. Dates use India Standard Time.</p><div class="row"><label>First sale date <input name="fromDate" type="date"></label><label>Last sale date <input name="toDate" type="date"></label></div><label for="payout-rows">CSV contents</label><textarea name="csv" id="payout-rows" rows="5" maxlength="100000" required placeholder="reference,amount,charges"></textarea><div><button>Compare payout</button></div></form></section>
        ${report?`<section class="panel stack"><h2>Latest comparison</h2><p class="muted">Imported ${date(report.imported)}. ${report.fromDate?`Checked missing sales from ${esc(report.fromDate)} through ${esc(report.toDate)}.`:'The comparison covers rows in this statement.'}</p>
        ${table(['Reference','Payout','Deductions','Order total','Variance','Status'],report.rows.map(r=>[
          esc(r.reference),r.amount===null?'—':cash(r.amount),r.charges===null?'—':cash(r.charges),r.expected===null?'—':cash(r.expected),r.variance===null?'—':cash(r.variance),badge(r.status)
        ]))}</section>`:''}`;
    }
    case 'customers': {
      const customers=db.customers||[];
      return head('Customers','Keep a directory of restaurant customer contacts.')+
        `<section class="panel stack"><h2>Customer directory</h2><form class="row" data-form="ops-customer">
        <label>Name <input name="name" maxlength="80" required></label>
        <label>Phone or email <input name="contact" maxlength="120" autocomplete="off" required></label>
        <button>Add customer</button></form>
        ${customers.length?table(['Name','Contact'],customers.map(c=>[esc(c.name),esc(c.contact)])):empty('No customers yet.')}</section>`;
    }
    default:
      throw Error('Unknown operations view.');
  }
}
