const header='Order,Channel,Event,Recorded at,Tender,Amount INR,Tax INR,Discount INR';
const validDate=value=>/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&Number.isFinite(Date.parse(value));
const amount=value=>{
  if(!/^-?\d{1,11}\.\d{2}$/.test(value)) throw Error('The export includes an invalid amount.');
  return Math.round(Number(value)*100);
};

export function addOutlet(reports,name,csv) {
  const outlet=name.trim();
  if(!outlet||outlet.length>60) throw Error('Enter an outlet name up to 60 characters.');
  if(csv.length>500000) throw Error('Choose a Billon sales export under 500 KB.');
  const lines=csv.replace(/^\uFEFF/,'').trim().split(/\r?\n/);
  if(lines.shift()!==header) throw Error('Use a sales CSV exported from this Billon release.');
  const entries=new Map();
  for(const line of lines) {
    if(!line) continue;
    const [id,channel,event,recorded,tender,value,tax,discount,...rest]=line.split(',');
    if(!/^B-\d+$/.test(id)||!['Dine-in','Takeaway','Online'].includes(channel)||!['Sale','Refund'].includes(event)||!validDate(recorded)||rest.length||!tender?.split('+').every(kind=>['Cash','Card','UPI'].includes(kind))) {
      throw Error('The export includes an invalid sales row.');
    }
    const key=id+' '+event;
    if(entries.has(key)) throw Error('The export contains a duplicate '+event.toLowerCase()+'.');
    const net=amount(value);
    if((event==='Sale'&&net<0)||(event==='Refund'&&net>0)) throw Error('The export includes an invalid transaction sign.');
    entries.set(key,{net,tax:amount(tax),discount:amount(discount),event});
  }
  reports.set(outlet.toLowerCase(),{name:outlet,entries:[...entries.values()]});
}

export function renderGroup(reports,{head,table,esc,cash,empty}) {
  const totals=entries=>entries.reduce((sum,row)=>({
    sales:sum.sales+(row.event==='Sale'?1:0), net:sum.net+row.net,tax:sum.tax+row.tax,discount:sum.discount+row.discount
  }),{sales:0,net:0,tax:0,discount:0});
  const row=({sales,net,tax,discount})=>[sales,cash(net),cash(tax),cash(discount)];
  return head('Outlet comparison','Compare sales exports from separate Billon outlets. Imports stay open in this tab.')+
    `<section class="panel stack"><h2>Import an outlet</h2><form class="row" data-form="group">
      <label>Outlet name <input name="name" required maxlength="60"></label>
      <label>Billon sales CSV <input name="file" type="file" accept=".csv,text/csv" required></label>
      <button>Compare outlet</button>
    </form><p class="muted">Importing the same outlet name replaces its previous file in this comparison.</p></section>
    <section class="panel stack"><h2>Sales across outlets</h2>${reports.size?table(['Outlet','Sales','Net sales','Tax','Discount'],[
      ...[...reports.values()].map(outlet=>[esc(outlet.name),...row(totals(outlet.entries))]),
      ['All outlets',...row(totals([...reports.values()].flatMap(o=>o.entries)))]
    ]):empty('No outlet exports loaded.')}</section>`;
}
