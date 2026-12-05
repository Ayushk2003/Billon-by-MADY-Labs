const token = location.hash.slice(1);
const heading = document.querySelector('#heading');
const instructions = document.querySelector('#instructions');
const notice = document.querySelector('#notice');
const form = document.querySelector('#guest-order');
const menu = document.querySelector('#menu');
const submit = document.querySelector('#submit-order');
const subtotal = document.querySelector('#subtotal');
const currency = new Intl.NumberFormat('en-IN', {style:'currency', currency:'INR'});
const entries = [];
let sending = false;

async function api(path, body) {
  const headers = { 'X-Billon-Guest-Token':token };
  if (body) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch('/api/' + path, {
      credentials:'omit', cache:'no-store', headers,
      ...(body ? { method:'POST', body:JSON.stringify(body) } : {}),
    });
  } catch {
    throw Error('Could not reach the outlet. Ask staff for help or try again.');
  }
  if (response.status === 404) throw Error('Open the table link shared by staff at your outlet.');
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'Ask staff for help with this order.');
  return data;
}

function selection() {
  return entries.map(({item, quantity}) => ({id:item.id, qty:Number(quantity.value)})).filter(line => line.qty > 0);
}

function updateSubtotal() {
  const price = entries.reduce((sum, {item, quantity}) => sum + item.price * Number(quantity.value), 0);
  subtotal.textContent = currency.format(price / 100);
  submit.disabled = sending || !selection().length;
}

function addItem(item) {
  const card = document.createElement('article');
  card.className = 'panel';
  const name = document.createElement('h2');
  name.textContent = item.name;
  const price = document.createElement('p');
  price.textContent = currency.format(item.price / 100);
  const label = document.createElement('label');
  label.textContent = 'Quantity ';
  const quantity = document.createElement('select');
  quantity.setAttribute('aria-label', 'Quantity for ' + item.name);
  for (let qty = 0; qty <= 20; qty++) quantity.add(new Option(String(qty), String(qty)));
  label.append(quantity);
  card.append(name, price, label);
  menu.append(card);
  entries.push({item, quantity});
}

function complete(orderId) {
  form.hidden = true;
  heading.textContent = 'Order requested';
  heading.focus();
  instructions.textContent = 'Staff will review your request before sending it to the kitchen.';
  notice.textContent = 'Order reference B-' + String(orderId).padStart(4, '0');
}

form.addEventListener('change', updateSubtotal);
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (sending) return;
  const lines = selection();
  if (!lines.length) return;
  if (lines.length > 20 || lines.reduce((sum,line)=>sum+line.qty,0) > 40) {
    notice.textContent = 'Choose at most 20 different dishes and 40 items in total, or ask staff for a larger order.';
    return;
  }
  sending = true;
  updateSubtotal();
  for (const {quantity} of entries) quantity.disabled = true;
  notice.textContent = 'Sending the request…';
  try {
    const data = await api('guest-order', {lines});
    complete(data.orderId);
  } catch (error) {
    notice.textContent = error.message;
  } finally {
    sending = false;
    for (const {quantity} of entries) quantity.disabled = false;
    updateSubtotal();
  }
});

async function start() {
  if (!/^[a-f0-9]{64}$/.test(token)) {
    notice.textContent = 'Open the table link shared by staff at your outlet.';
    return;
  }
  try {
    const data = await api('guest-menu');
    heading.textContent = 'Order at table ' + data.table.slice(1);
    if (data.orderId !== null) {
      complete(data.orderId);
      return;
    }
    if (!data.items.length) {
      notice.textContent = 'The menu has no available items. Ask staff to take your order.';
      return;
    }
    for (const item of data.items) addItem(item);
    form.hidden = false;
    notice.textContent = '';
  } catch (error) {
    notice.textContent = error.message;
  }
}

start();
