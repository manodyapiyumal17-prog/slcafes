const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.PGLITE_TEST = 'true';
process.env.SEED_DEMO_DATA = 'true';
process.env.ADMIN_EMAIL = 'admin@test.local';
process.env.ADMIN_PASSWORD = 'test-admin-password-which-is-long';

const { app, pool, databaseReady } = require('../server');

let server;
let baseUrl;
let ownerCookie;
let secondOwnerCookie;
let adminCookie;
let cafeId;
let menuItemId;

test('PostgreSQL API: directory, owner approval, isolation, guest ordering and reviews', async t => {
  await databaseReady;
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await pool.end();
  });

  const health = await request('/healthz');
  assert.equal(health.response.status, 200);
  assert.equal(health.data.database, 'postgresql');

  const publicList = await request('/api/cafes');
  assert.equal(publicList.response.status, 200);
  assert.equal(publicList.data.cafes.length, 4);

  const signup = await request('/api/auth/signup', { method: 'POST', body: {
    ownerName: 'Test Owner', cafeName: 'Harbour Test Cafe', city: 'Negombo',
    address: '12 Sea Road, Negombo', cafePhone: '0312233445', email: 'owner@test.lk',
    ownerPhone: '0771234567', password: 'a-test-password-long-enough',
    description: 'A test cafe listing for the end-to-end integration test.'
  } });
  assert.equal(signup.response.status, 201, JSON.stringify(signup.data));
  ownerCookie = signup.cookie;
  cafeId = signup.data.cafe.id;
  assert.equal(signup.data.cafe.status, 'pending');

  const duplicateSignup = await request('/api/auth/signup', { method: 'POST', body: {
    ownerName: 'Duplicate Owner', cafeName: 'Other Cafe', city: 'Colombo',
    address: '20 Park Road, Colombo', email: 'owner@test.lk', ownerPhone: '0771234569',
    password: 'a-different-long-password', description: 'This duplicate should not create another account.'
  } });
  assert.equal(duplicateSignup.response.status, 409);

  const publicBeforeApproval = await request('/api/cafes');
  assert.equal(publicBeforeApproval.data.cafes.some(cafe => cafe.id === cafeId), false);

  const portal = await request('/api/owner/portal', {}, ownerCookie);
  assert.equal(portal.response.status, 200);
  assert.equal(portal.data.cafe.id, cafeId);
  assert.equal(portal.data.cafe.status, 'pending');
  assert.equal(portal.data.orders.length, 0);

  const ownerLogin = await request('/api/auth/login', { method: 'POST', body: {
    identifier: 'owner@test.lk', password: 'a-test-password-long-enough'
  } });
  assert.equal(ownerLogin.response.status, 200, JSON.stringify(ownerLogin.data));
  ownerCookie = ownerLogin.cookie;

  const profileUpdate = await request('/api/owner/cafe', { method: 'PATCH', body: {
    serviceChargePct: 10, isOpen: true, hours: '8:00 AM – 8:00 PM'
  } }, ownerCookie);
  assert.equal(profileUpdate.response.status, 200);
  assert.equal(profileUpdate.data.cafe.serviceChargePct, 10);

  const addMenu = await request('/api/owner/menu', { method: 'POST', body: {
    name: 'Ceylon Test Latte', category: 'Coffee', description: 'A warm espresso drink.', price: 900
  } }, ownerCookie);
  assert.equal(addMenu.response.status, 201, JSON.stringify(addMenu.data));
  menuItemId = addMenu.data.item.id;

  const editMenu = await request(`/api/owner/menu/${encodeURIComponent(menuItemId)}`, { method: 'PUT', body: {
    name: 'Ceylon Test Latte', category: 'Coffee', description: 'A warm espresso drink.', price: 900
  } }, ownerCookie);
  assert.equal(editMenu.response.status, 200);
  assert.equal(editMenu.data.item.price, 900);

  const table = await request('/api/owner/tables', { method: 'POST', body: {
    code: 'T-03', zone: 'Courtyard', note: 'Scan this QR to order.'
  } }, ownerCookie);
  assert.equal(table.response.status, 201, JSON.stringify(table.data));
  assert.equal(table.data.table.code, 'T-03');

  const markSoldOut = await request(`/api/owner/menu/${encodeURIComponent(menuItemId)}/stock`, { method: 'PATCH', body: { inStock: false } }, ownerCookie);
  assert.equal(markSoldOut.response.status, 200);

  const secondSignup = await request('/api/auth/signup', { method: 'POST', body: {
    ownerName: 'Second Owner', cafeName: 'Second Sample Cafe', city: 'Colombo',
    address: '20 Park Road, Colombo', email: 'second@test.lk', ownerPhone: '0771234568',
    password: 'another-test-password-long', description: 'Another cafe account used to verify tenant isolation.'
  } });
  assert.equal(secondSignup.response.status, 201, JSON.stringify(secondSignup.data));
  secondOwnerCookie = secondSignup.cookie;
  const secondPortal = await request('/api/owner/portal', {}, secondOwnerCookie);
  assert.equal(secondPortal.data.cafe.id, secondSignup.data.cafe.id);
  assert.notEqual(secondPortal.data.cafe.id, cafeId);
  assert.equal(secondPortal.data.menu.length, 0);

  const adminLogin = await request('/api/admin/login', { method: 'POST', body: { email: 'admin@test.local', password: 'test-admin-password-which-is-long' } });
  assert.equal(adminLogin.response.status, 200, JSON.stringify(adminLogin.data));
  adminCookie = adminLogin.cookie;
  const overviewBefore = await request('/api/admin/overview', {}, adminCookie);
  assert.equal(overviewBefore.response.status, 200);
  assert.equal(overviewBefore.data.counts.pending, 2);

  const approve = await request(`/api/admin/cafes/${encodeURIComponent(cafeId)}/status`, { method: 'PATCH', body: { status: 'approved' } }, adminCookie);
  assert.equal(approve.response.status, 200, JSON.stringify(approve.data));

  const publicAfterApproval = await request(`/api/cafes/${encodeURIComponent(cafeId)}`);
  assert.equal(publicAfterApproval.response.status, 200);
  assert.equal(publicAfterApproval.data.cafe.status, undefined);
  assert.equal(publicAfterApproval.data.menu.length, 1);
  assert.equal(publicAfterApproval.data.tables.some(item => item.code === 'T-03'), true);

  const soldOutOrder = await request(`/api/cafes/${encodeURIComponent(cafeId)}/orders`, { method: 'POST', body: {
    tableCode: 'T-03', items: [{ menuItemId, quantity: 1 }]
  } });
  assert.equal(soldOutOrder.response.status, 409);
  const restock = await request(`/api/owner/menu/${encodeURIComponent(menuItemId)}/stock`, { method: 'PATCH', body: { inStock: true } }, ownerCookie);
  assert.equal(restock.response.status, 200);

  const order = await request(`/api/cafes/${encodeURIComponent(cafeId)}/orders`, { method: 'POST', body: {
    tableCode: 'T-03', customerName: 'Guest Tester', customerPhone: '0777654321', notes: 'Less sugar', channel: 'web',
    items: [{ menuItemId, quantity: 2, price: 1 }]
  } });
  assert.equal(order.response.status, 201, JSON.stringify(order.data));
  assert.equal(order.data.order.subtotal, 1800, 'server uses database prices rather than client-submitted prices');
  assert.equal(order.data.order.serviceCharge, 180);
  assert.equal(order.data.order.total, 1980);

  const crossTenantOrder = await request(`/api/cafes/${encodeURIComponent(cafeId)}/orders`, { method: 'POST', body: {
    tableCode: 'T-01', items: [{ menuItemId: secondPortal.data.menu[0]?.id || 'not-an-item', quantity: 1 }]
  } });
  assert.equal(crossTenantOrder.response.status, 400);

  const ownerOrders = await request('/api/owner/portal', {}, ownerCookie);
  assert.equal(ownerOrders.data.orders.length, 1);
  assert.equal(ownerOrders.data.orders[0].customerName, 'Guest Tester');
  assert.equal(ownerOrders.data.orders[0].items.length, 1);
  const otherOwnerPortal = await request('/api/owner/portal', {}, secondOwnerCookie);
  assert.equal(otherOwnerPortal.data.orders.length, 0);

  const orderStatus = await request(`/api/owner/orders/${encodeURIComponent(ownerOrders.data.orders[0].id)}/status`, { method: 'PATCH', body: { status: 'preparing' } }, ownerCookie);
  assert.equal(orderStatus.response.status, 200);
  const orderStatusOtherOwner = await request(`/api/owner/orders/${encodeURIComponent(ownerOrders.data.orders[0].id)}/status`, { method: 'PATCH', body: { status: 'completed' } }, secondOwnerCookie);
  assert.equal(orderStatusOtherOwner.response.status, 404);

  const review = await request(`/api/cafes/${encodeURIComponent(cafeId)}/reviews`, { method: 'POST', body: {
    author: 'Happy Guest', rating: 5, highlight: 'Great coffee', comment: 'Very good coffee and friendly service.'
  } });
  assert.equal(review.response.status, 201);
  const refreshed = await request(`/api/cafes/${encodeURIComponent(cafeId)}`);
  assert.equal(refreshed.data.reviews.length, 1);
  assert.equal(refreshed.data.cafe.reviewCount, 1);

  const qr = await fetch(`${baseUrl}/api/qr.svg?text=${encodeURIComponent('https://example.com/?cafe=demo')}`);
  assert.equal(qr.status, 200);
  assert.match(qr.headers.get('content-type'), /image\/svg\+xml/);
  assert.match(await qr.text(), /<svg/);
});

async function request(path, options = {}, cookie = '') {
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
  const cookieHeader = response.headers.get('set-cookie') || '';
  return { response, data, cookie: cookieHeader.split(';')[0] };
}
