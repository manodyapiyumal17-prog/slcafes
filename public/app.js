'use strict';

const state = {
  cafes: [],
  activeCafe: null,
  activeCategory: 'All',
  selectedCity: '',
  searchQuery: '',
  currentView: 'explore',
  selectedTable: '',
  cart: [],
  cartCafeId: '',
  reviewRating: 5,
  ownerUser: null,
  ownerCafe: null,
  ownerPortal: null,
  ownerTab: 'orders',
  editingMenuId: '',
  editingTableId: '',
  adminSignedIn: false,
  adminOverview: null,
  toastTimer: null
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function formatMoney(value) {
  const amount = Number(value || 0);
  return `Rs. ${amount.toLocaleString('en-LK', { maximumFractionDigits: 0 })}`;
}

function formatDate(value) {
  if (!value) return 'Just now';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('en-LK', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function stars(value) {
  const count = Math.max(0, Math.min(5, Math.round(Number(value) || 0)));
  return `<span class="review-stars" aria-label="${count} out of 5 stars">${'★'.repeat(count)}<span class="muted-stars">${'★'.repeat(5 - count)}</span></span>`;
}

async function api(url, options = {}) {
  const request = { method: options.method || 'GET', credentials: 'same-origin', headers: { ...(options.headers || {}) } };
  if (options.body !== undefined) {
    request.headers['Content-Type'] = 'application/json';
    request.body = JSON.stringify(options.body);
  }
  const response = await fetch(url, request);
  const type = response.headers.get('content-type') || '';
  const payload = type.includes('application/json') ? await response.json() : null;
  if (!response.ok) throw new Error(payload?.error || `Request failed (${response.status}).`);
  return payload || {};
}

function showToast(message) {
  const toast = $('#toast');
  $('#toast-message').textContent = message;
  toast.classList.add('is-visible');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 3300);
}

function setActiveNavigation(viewName) {
  $$('.nav-link').forEach(button => button.classList.toggle('is-active',
    (viewName === 'explore' && button.dataset.action === 'explore') ||
    (viewName === 'owner' && button.dataset.action === 'owner')));
}

function showView(viewName) {
  state.currentView = viewName;
  ['explore', 'cafe', 'owner', 'admin'].forEach(name => {
    $(`#${name}-view`).classList.toggle('hidden', name !== viewName);
  });
  setActiveNavigation(viewName);
  $('#mobile-nav').classList.remove('is-open');
  renderFloatingCart();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function openModal(id) {
  const modal = $(`#${id}`);
  if (!modal) return;
  modal.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  const firstControl = modal.querySelector('input, button, select, textarea, a[href]');
  if (firstControl) setTimeout(() => firstControl.focus(), 20);
}

function closeModal(modal) {
  if (!modal) return;
  modal.classList.add('hidden');
  if ($$('.modal-backdrop:not(.hidden)').length === 0) document.body.style.overflow = '';
}

function closeAllModals() {
  $$('.modal-backdrop').forEach(modal => modal.classList.add('hidden'));
  document.body.style.overflow = '';
}

function phoneDigits(value) {
  return String(value || '').replace(/\D/g, '');
}

function displayPhone(value) {
  const digits = phoneDigits(value);
  if (!digits) return '';
  if (digits.startsWith('94')) return `+${digits}`;
  return digits;
}

function whatsappNumber(value) {
  let digits = phoneDigits(value);
  if (digits.startsWith('0')) digits = `94${digits.slice(1)}`;
  return digits;
}

function safeExternalImage(value) {
  const url = String(value || '');
  return /^https:\/\//i.test(url) ? url : '';
}

function setImageFallbacks(root = document) {
  $$('img[data-fallback]', root).forEach(image => {
    image.addEventListener('error', () => {
      image.removeAttribute('src');
      image.classList.add('image-unavailable');
    }, { once: true });
  });
}

function cafeTags(cafe) {
  const categories = [...new Set((cafe.menu || []).map(item => item.category).filter(Boolean))];
  return ['QR menu', ...categories.slice(0, 2)];
}

function renderCityFilters() {
  const cities = [...new Set(state.cafes.map(cafe => cafe.city).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const select = $('#city-filter');
  const current = state.selectedCity;
  select.innerHTML = `<option value="">All locations</option>${cities.map(city => `<option value="${escapeHtml(city)}">${escapeHtml(city)}</option>`).join('')}`;
  select.value = current;
  $('#city-pills').innerHTML = [
    `<button class="filter-pill ${current ? '' : 'is-active'}" type="button" data-city="">All locations</button>`,
    ...cities.slice(0, 8).map(city => `<button class="filter-pill ${current === city ? 'is-active' : ''}" type="button" data-city="${escapeHtml(city)}">${escapeHtml(city)}</button>`)
  ].join('');
}

function filteredCafes() {
  const query = state.searchQuery.trim().toLowerCase();
  return state.cafes.filter(cafe => {
    if (state.selectedCity && cafe.city.toLowerCase() !== state.selectedCity.toLowerCase()) return false;
    if (!query) return true;
    const haystack = [cafe.name, cafe.city, cafe.address, cafe.description].join(' ').toLowerCase();
    return haystack.includes(query);
  });
}

function renderCafeCards() {
  const cafes = filteredCafes();
  $('#directory-count').textContent = cafes.length === 1 ? '1 cafe to explore' : `${cafes.length} cafes to explore`;
  $('#cafe-grid').classList.toggle('hidden', cafes.length === 0);
  $('#empty-state').classList.toggle('hidden', cafes.length !== 0);
  $('#cafe-grid').innerHTML = cafes.map(cafe => {
    const image = safeExternalImage(cafe.coverUrl);
    const tags = ['QR menu', cafe.serviceChargePct ? `${Number(cafe.serviceChargePct)}% service` : 'No service charge'];
    return `<article class="cafe-card">
      <div class="cafe-cover">
        ${image ? `<img data-fallback src="${escapeHtml(image)}" alt="${escapeHtml(cafe.name)} cafe" loading="lazy">` : ''}
        ${cafe.isDemo ? '<span class="cafe-badge">SAMPLE LISTING</span>' : '<span class="cafe-badge">APPROVED CAFE</span>'}
        <span class="cafe-open-badge ${cafe.isOpen ? '' : 'is-closed'}">${cafe.isOpen ? 'Open now' : 'Closed'}</span>
      </div>
      <div class="cafe-card-body">
        <div class="cafe-city"><span class="pin">⌖</span>${escapeHtml(cafe.city)}</div>
        <div class="cafe-title-row"><h3>${escapeHtml(cafe.name)}</h3><span class="rating"><span class="rating-star">★</span>${cafe.reviewCount ? Number(cafe.rating).toFixed(1) : 'New'} <span class="review-count">(${Number(cafe.reviewCount || 0)})</span></span></div>
        <p class="cafe-address">${escapeHtml(cafe.address)}</p>
        <div class="cafe-tags">${tags.map(tag => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>
        <div class="cafe-card-foot"><small>${escapeHtml(cafe.hours || 'Hours vary')}</small><button class="button button-primary" type="button" data-action="open-cafe" data-cafe="${escapeHtml(cafe.id)}">View cafe <span>→</span></button></div>
      </div>
    </article>`;
  }).join('');
  setImageFallbacks($('#cafe-grid'));
}

function setQueryAddress(cafeId = '', tableCode = '') {
  const url = new URL(window.location.href);
  url.search = '';
  if (cafeId) url.searchParams.set('cafe', cafeId);
  if (tableCode) url.searchParams.set('table', tableCode);
  history.pushState({}, '', url.pathname + url.search + url.hash);
}

async function openCafe(cafeId, tableCode = '') {
  if (!cafeId) return;
  if (state.cart.length && state.cartCafeId && state.cartCafeId !== cafeId) {
    state.cart = [];
    state.cartCafeId = '';
    showToast('Your previous cafe cart was cleared.');
  }
  try {
    const result = await api(`/api/cafes/${encodeURIComponent(cafeId)}`);
    state.activeCafe = { ...result.cafe, menu: result.menu || [], tables: result.tables || [], reviews: result.reviews || [] };
    state.activeCategory = 'All';
    state.selectedTable = (result.tables || []).some(table => table.code === tableCode)
      ? tableCode
      : ((result.tables || [])[0]?.code || '');
    state.cartCafeId = state.cart.length ? cafeId : '';
    renderCafeDetail();
    showView('cafe');
    setQueryAddress(cafeId, state.selectedTable);
  } catch (error) {
    showToast(error.message);
  }
}

function publicReviewCard(review) {
  return `<article class="public-review"><div class="public-review-top"><strong>${escapeHtml(review.author)}</strong><span>${stars(review.rating)}</span></div><p>${escapeHtml(review.comment)}</p>${review.highlight ? `<span class="review-highlight">${escapeHtml(review.highlight)}</span>` : ''}</article>`;
}

function renderMenuCards() {
  const cafe = state.activeCafe;
  if (!cafe) return;
  const items = cafe.menu || [];
  const categories = ['All', ...new Set(items.map(item => item.category).filter(Boolean))];
  const shownItems = state.activeCategory === 'All' ? items : items.filter(item => item.category === state.activeCategory);
  $('#menu-categories').innerHTML = categories.map(category => `<button class="category-chip ${category === state.activeCategory ? 'is-active' : ''}" type="button" data-action="menu-category" data-category="${escapeHtml(category)}">${escapeHtml(category)}</button>`).join('');
  $('#menu-grid').innerHTML = shownItems.length ? shownItems.map(item => {
    const image = safeExternalImage(item.photoUrl);
    return `<article class="menu-card">
      <div class="menu-photo">${image ? `<img data-fallback src="${escapeHtml(image)}" alt="${escapeHtml(item.name)}" loading="lazy">` : ''}${item.inStock ? '' : '<span class="sold-out-label">Sold out</span>'}</div>
      <div class="menu-card-content"><div class="menu-category-label">${escapeHtml(item.category)}</div><h3>${escapeHtml(item.name)}</h3><p>${escapeHtml(item.description || 'Prepared fresh at the cafe.')}</p><div class="menu-card-bottom"><span class="menu-price">${formatMoney(item.price)}</span><button class="add-button" type="button" data-action="add-to-cart" data-item="${escapeHtml(item.id)}" aria-label="Add ${escapeHtml(item.name)} to cart" ${item.inStock && cafe.isOpen ? '' : 'disabled'}>+</button></div></div>
    </article>`;
  }).join('') : '<div class="empty-panel">No menu items in this category just yet.</div>';
  setImageFallbacks($('#menu-grid'));
}

function renderCafeDetail() {
  const cafe = state.activeCafe;
  if (!cafe) return;
  const image = safeExternalImage(cafe.coverUrl);
  const average = cafe.reviews.length ? cafe.reviews.reduce((sum, review) => sum + Number(review.rating), 0) / cafe.reviews.length : 0;
  const phone = displayPhone(cafe.phone);
  const waNumber = whatsappNumber(cafe.phone);
  const tableOptions = cafe.tables.length
    ? cafe.tables.map(table => `<option value="${escapeHtml(table.code)}" ${state.selectedTable === table.code ? 'selected' : ''}>${escapeHtml(table.code)}${table.zone ? ` · ${escapeHtml(table.zone)}` : ''}</option>`).join('')
    : '<option value="">Counter / takeaway</option>';

  $('#cafe-view').innerHTML = `
    <button class="cafe-back" type="button" data-action="back-to-directory"><span>←</span> All cafes</button>
    <div class="detail-hero">${image ? `<img data-fallback src="${escapeHtml(image)}" alt="${escapeHtml(cafe.name)}" loading="eager">` : ''}<div class="detail-hero-copy"><div class="eyebrow"><span class="eyebrow-dot"></span>${escapeHtml(cafe.city)}${cafe.isDemo ? ' · SAMPLE LISTING' : ' · APPROVED CAFE'}</div><h1>${escapeHtml(cafe.name)}</h1><p>${escapeHtml(cafe.description)}</p></div></div>
    <div class="detail-meta"><span><b>★ ${cafe.reviews.length ? average.toFixed(1) : 'New'}</b> · ${cafe.reviews.length} reviews</span><span>⌖ ${escapeHtml(cafe.address)}</span><span>${cafe.isOpen ? '● Open' : '● Closed'}</span><span>◷ ${escapeHtml(cafe.hours || 'Hours vary')}</span></div>
    <div class="detail-layout"><main class="detail-main">
      <div class="detail-section-head"><div><h2>Made fresh for you.</h2><p>Pick a table, choose your favourites and send your order directly to the cafe.</p></div><label class="sr-only" for="table-selector">Choose your table</label><select class="table-picker" id="table-selector" ${cafe.tables.length ? '' : 'disabled'}>${tableOptions}</select></div>
      <div class="menu-categories" id="menu-categories"></div><div class="menu-grid" id="menu-grid"></div>
      <section class="review-layout" aria-label="Cafe reviews and feedback"><div class="review-form-card"><h3>Leave a little love.</h3><p>No account needed. Tell others how it was.</p><form id="review-form" class="form-stack"><label>Your name<input name="author" required minlength="2" maxlength="60" placeholder="Name or nickname"></label><label>Your rating<div class="star-picker" id="review-star-picker">${[1,2,3,4,5].map(rating => `<button type="button" class="${rating <= state.reviewRating ? 'is-selected' : ''}" aria-label="${rating} star${rating > 1 ? 's' : ''}" data-action="review-rating" data-rating="${rating}">★</button>`).join('')}</div></label><label>What stood out?<select name="highlight"><option value="">Choose one (optional)</option><option>Great coffee</option><option>Friendly service</option><option>Lovely atmosphere</option><option>Good value</option><option>Fast QR service</option></select></label><label>Your review<textarea name="comment" required minlength="8" maxlength="1000" rows="3" placeholder="Share a few words…"></textarea></label><button class="button button-primary button-wide" type="submit">Post review</button></form></div><div class="review-feed-card"><h3>From the community</h3><p>${cafe.reviews.length} guest ${cafe.reviews.length === 1 ? 'review' : 'reviews'}</p><div class="review-feed">${cafe.reviews.length ? cafe.reviews.map(publicReviewCard).join('') : '<div class="empty-panel">No reviews yet — yours can be the first.</div>'}</div></div></section>
    </main><aside class="detail-sidebar"><div class="info-card"><h3>Visit the cafe</h3><div class="info-line"><span>⌖</span><span><strong>${escapeHtml(cafe.address)}</strong></span></div><div class="info-line"><span>◷</span><span>${escapeHtml(cafe.hours || 'Contact cafe for today’s hours')}</span></div><div class="info-line"><span>◎</span><span>${phone ? escapeHtml(phone) : 'Phone not listed'}</span></div>${phone ? `<a class="button button-outline" href="tel:${escapeHtml(phoneDigits(cafe.phone))}">Call cafe</a>` : ''}</div><div class="info-card"><h3>Simple & direct.</h3><div class="info-line"><span>01</span><span>Order is saved to the cafe’s live order list.</span></div><div class="info-line"><span>02</span><span>Pay the cafe directly — no online payment taken.</span></div>${waNumber ? `<a class="button button-quiet" href="https://wa.me/${escapeHtml(waNumber)}" target="_blank" rel="noopener noreferrer">Message on WhatsApp ↗</a>` : ''}</div></aside></div>`;
  renderMenuCards();
  setImageFallbacks($('#cafe-view'));
  renderFloatingCart();
}

function renderFloatingCart() {
  const visible = state.currentView === 'cafe' && state.cart.length > 0;
  $('#floating-cart').classList.toggle('hidden', !visible);
  if (!visible) return;
  const qty = state.cart.reduce((sum, item) => sum + item.quantity, 0);
  const subtotal = state.cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const fee = Number(state.activeCafe?.serviceChargePct || 0);
  $('#cart-count').textContent = String(qty);
  $('#cart-total').textContent = formatMoney(subtotal + Math.round(subtotal * fee / 100));
}

function addToCart(itemId) {
  const cafe = state.activeCafe;
  const item = cafe?.menu.find(menuItem => menuItem.id === itemId);
  if (!cafe || !item || !item.inStock || !cafe.isOpen) return;
  if (state.cartCafeId && state.cartCafeId !== cafe.id) state.cart = [];
  state.cartCafeId = cafe.id;
  const existing = state.cart.find(line => line.menuItemId === item.id);
  if (existing) existing.quantity = Math.min(20, existing.quantity + 1);
  else state.cart.push({ menuItemId: item.id, name: item.name, price: item.price, quantity: 1 });
  renderFloatingCart();
  showToast(`${item.name} added to your order.`);
}

function changeCartQuantity(itemId, delta) {
  const line = state.cart.find(item => item.menuItemId === itemId);
  if (!line) return;
  line.quantity += delta;
  if (line.quantity <= 0) state.cart = state.cart.filter(item => item.menuItemId !== itemId);
  line.quantity = Math.min(20, line.quantity);
  if (!state.cart.length) state.cartCafeId = '';
  renderCheckout();
  renderFloatingCart();
}

function renderCheckout() {
  const cafe = state.activeCafe;
  if (!cafe || !state.cart.length) return;
  $('#checkout-cafe-label').textContent = `${cafe.name} · ${state.selectedTable || 'Counter / takeaway'}`;
  $('#checkout-items').innerHTML = state.cart.map(item => `<div class="checkout-line"><div><strong>${escapeHtml(item.name)}</strong><small>${formatMoney(item.price)} each · ${formatMoney(item.price * item.quantity)}</small></div><div class="quantity-controls"><button type="button" data-action="cart-minus" data-item="${escapeHtml(item.menuItemId)}" aria-label="Remove one">−</button><span>${item.quantity}</span><button type="button" data-action="cart-plus" data-item="${escapeHtml(item.menuItemId)}" aria-label="Add one">+</button></div></div>`).join('');
  const subtotal = state.cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const fee = Number(cafe.serviceChargePct || 0);
  const serviceCharge = Math.round(subtotal * fee / 100);
  $('#checkout-summary').innerHTML = `<div class="summary-row"><span>Subtotal</span><strong>${formatMoney(subtotal)}</strong></div><div class="summary-row"><span>Service charge (${fee}%)</span><strong>${formatMoney(serviceCharge)}</strong></div><div class="summary-row total"><span>Total</span><strong>${formatMoney(subtotal + serviceCharge)}</strong></div>`;
}

function openCheckout() {
  if (!state.cart.length || !state.activeCafe) return;
  renderCheckout();
  openModal('checkout-modal');
}

function buildOrderMessage(order) {
  const lines = order.items.map(item => `• ${item.quantity} × ${item.name} — ${formatMoney(item.price * item.quantity)}`).join('\n');
  return `Order ${order.orderNumber} — ${order.cafeName}\nTable: ${order.tableCode || 'Counter / takeaway'}\n${lines}\nSubtotal: ${formatMoney(order.subtotal)}\nService charge: ${formatMoney(order.serviceCharge)}\nTOTAL: ${formatMoney(order.total)}\nCustomer: ${order.customerName}${order.customerPhone ? ` · ${order.customerPhone}` : ''}${order.notes ? `\nNotes: ${order.notes}` : ''}`;
}

async function submitCheckout(event) {
  event.preventDefault();
  const submitter = event.submitter;
  const channel = submitter?.value === 'whatsapp' ? 'whatsapp' : 'web';
  const buttons = $$('#checkout-form button[type="submit"]');
  buttons.forEach(button => { button.disabled = true; });
  try {
    const form = new FormData(event.currentTarget);
    const result = await api(`/api/cafes/${encodeURIComponent(state.activeCafe.id)}/orders`, {
      method: 'POST',
      body: {
        customerName: form.get('customerName'),
        customerPhone: form.get('customerPhone'),
        notes: form.get('notes'),
        tableCode: state.selectedTable,
        channel,
        items: state.cart.map(item => ({ menuItemId: item.menuItemId, quantity: item.quantity }))
      }
    });
    const order = result.order;
    closeModal($('#checkout-modal'));
    state.cart = [];
    state.cartCafeId = '';
    renderFloatingCart();
    $('#receipt-detail').textContent = `${state.activeCafe.name} has received your order. Please check with the cafe for preparation time.`;
    $('#receipt-number').textContent = `${order.orderNumber} · ${formatMoney(order.total)}`;
    const waLink = $('#receipt-whatsapp');
    const wa = whatsappNumber(state.activeCafe.phone);
    if (wa) {
      waLink.href = `https://wa.me/${encodeURIComponent(wa)}?text=${encodeURIComponent(buildOrderMessage(order))}`;
      waLink.classList.remove('hidden');
    } else {
      waLink.classList.add('hidden');
    }
    openModal('receipt-modal');
    showToast('Order saved to the cafe.');
  } catch (error) {
    showToast(error.message);
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
}

async function submitReview(event) {
  event.preventDefault();
  if (!state.activeCafe) return;
  const form = new FormData(event.currentTarget);
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api(`/api/cafes/${encodeURIComponent(state.activeCafe.id)}/reviews`, {
      method: 'POST',
      body: { author: form.get('author'), rating: state.reviewRating, highlight: form.get('highlight'), comment: form.get('comment') }
    });
    state.reviewRating = 5;
    showToast('Thanks for sharing your cafe review.');
    await refreshCafeDetail();
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
  }
}

async function refreshCafeDetail() {
  if (!state.activeCafe) return;
  const cafeId = state.activeCafe.id;
  const table = state.selectedTable;
  const result = await api(`/api/cafes/${encodeURIComponent(cafeId)}`);
  state.activeCafe = { ...result.cafe, menu: result.menu || [], tables: result.tables || [], reviews: result.reviews || [] };
  state.selectedTable = state.activeCafe.tables.some(item => item.code === table) ? table : (state.activeCafe.tables[0]?.code || '');
  renderCafeDetail();
}

function openAuthModal(mode = 'login') {
  setAuthMode(mode);
  openModal('auth-modal');
}

function setAuthMode(mode) {
  const signup = mode === 'signup';
  $('#owner-login-form').classList.toggle('hidden', signup);
  $('#owner-signup-form').classList.toggle('hidden', !signup);
  $$('.auth-tab').forEach(button => button.classList.toggle('is-active', button.dataset.authTab === (signup ? 'signup' : 'login')));
  $('#auth-title').textContent = signup ? 'Let’s put your cafe on the map.' : 'Welcome back.';
  $('#auth-intro').textContent = signup ? 'Create your owner account and start setting up the listing.' : 'Sign in to manage your cafe listing.';
}

async function submitOwnerLogin(event) {
  event.preventDefault();
  const formData = new FormData(event.currentTarget);
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const result = await api('/api/auth/login', { method: 'POST', body: { identifier: formData.get('identifier'), password: formData.get('password') } });
    state.ownerUser = result.user;
    state.ownerCafe = result.cafe;
    state.ownerPortal = null;
    event.currentTarget.reset();
    closeModal($('#auth-modal'));
    updateOwnerAccountButton();
    showToast(`Welcome back, ${result.user.name}.`);
    await showOwnerPage();
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
  }
}

async function submitOwnerSignup(event) {
  event.preventDefault();
  const formData = new FormData(event.currentTarget);
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const body = Object.fromEntries(formData.entries());
    const result = await api('/api/auth/signup', { method: 'POST', body });
    state.ownerUser = result.user;
    state.ownerCafe = result.cafe;
    state.ownerPortal = null;
    event.currentTarget.reset();
    closeModal($('#auth-modal'));
    updateOwnerAccountButton();
    showToast(result.message || 'Cafe profile created.');
    await showOwnerPage();
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
  }
}

function updateOwnerAccountButton() {
  const button = $('#owner-account-button');
  if (state.ownerUser) {
    button.textContent = `${state.ownerUser.name.split(' ')[0]} · Portal`;
    button.classList.add('is-owner-signed-in');
  } else {
    button.textContent = 'Owner sign in';
    button.classList.remove('is-owner-signed-in');
  }
}

async function showOwnerPage() {
  showView('owner');
  const signedIn = Boolean(state.ownerUser);
  $('#owner-signin-card').classList.toggle('hidden', signedIn);
  $('#owner-dashboard').classList.toggle('hidden', !signedIn);
  $('#owner-heading-action').textContent = signedIn ? 'Switch account' : 'Create account';
  $('#owner-heading-action').dataset.action = signedIn ? 'owner-login' : 'owner-signup';
  if (signedIn) await loadOwnerPortal();
}

function setOwnerTab(tab) {
  state.ownerTab = tab;
  $$('.portal-tab').forEach(button => button.classList.toggle('is-active', button.dataset.ownerTab === tab));
  renderOwnerWorkspace();
}

async function loadOwnerPortal() {
  if (!state.ownerUser) return;
  try {
    const portal = await api('/api/owner/portal');
    state.ownerPortal = portal;
    state.ownerCafe = portal.cafe;
    updateOwnerAccountButton();
    renderOwnerDashboard();
  } catch (error) {
    if (error.message.toLowerCase().includes('sign in')) {
      state.ownerUser = null;
      state.ownerCafe = null;
      state.ownerPortal = null;
      updateOwnerAccountButton();
      $('#owner-signin-card').classList.remove('hidden');
      $('#owner-dashboard').classList.add('hidden');
    }
    showToast(error.message);
  }
}

function renderOwnerDashboard() {
  const portal = state.ownerPortal;
  if (!portal) return;
  const cafe = portal.cafe;
  const status = cafe.status;
  const pill = $('#owner-status-pill');
  pill.className = `status-pill ${status === 'approved' ? 'status-approved' : status === 'rejected' || status === 'suspended' ? 'status-rejected' : ''}`;
  pill.textContent = status === 'approved' ? 'LIVE · APPROVED' : status === 'pending' ? 'PENDING APPROVAL' : status.toUpperCase();
  $('#owner-cafe-title').textContent = cafe.name;
  $('#owner-cafe-subtitle').textContent = `${portal.user.name} · ${cafe.city}`;
  const banner = $('#owner-status-banner');
  banner.className = `approval-banner ${status}`;
  if (status === 'approved') banner.innerHTML = '<strong>Your cafe is live in the public directory.</strong> Changes to your profile and menu will be visible to guests right away.';
  else if (status === 'rejected') banner.innerHTML = `<strong>Your listing needs another look.</strong> ${escapeHtml(cafe.reviewNote || 'Please contact the platform admin for guidance.')} You can keep editing your profile and request a review from the admin.`;
  else if (status === 'suspended') banner.innerHTML = `<strong>Your listing is currently hidden.</strong> ${escapeHtml(cafe.reviewNote || 'Contact the platform admin if you need help.')}`;
  else banner.innerHTML = '<strong>Your cafe is pending approval.</strong> It is private for now. Add your menu and QR tables while the platform admin reviews your listing.';
  const totalRevenue = portal.orders.filter(order => order.status !== 'cancelled').reduce((sum, order) => sum + order.total, 0);
  const newOrders = portal.orders.filter(order => order.status === 'new').length;
  $('#owner-stats').innerHTML = [
    ['Orders received', portal.orders.length],
    ['Needs attention', newOrders],
    ['Menu items', portal.menu.length],
    ['Order value', formatMoney(totalRevenue)]
  ].map(([label, value]) => `<div class="stat-card"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`).join('');
  $('#nav-order-count').textContent = String(newOrders);
  renderOwnerWorkspace();
}

function emptyPanel(message) {
  return `<div class="empty-panel">${escapeHtml(message)}</div>`;
}

function renderOwnerWorkspace() {
  const portal = state.ownerPortal;
  if (!portal) return;
  const container = $('#owner-workspace');
  if (state.ownerTab === 'orders') {
    const orders = portal.orders || [];
    container.innerHTML = `<div class="workspace-heading"><div><h3>Live orders</h3><p>New QR and web orders land here automatically.</p></div><span class="status-pill status-neutral">${orders.length} TOTAL</span></div>${orders.length ? `<div class="order-list">${orders.map(order => {
      const lines = order.items.map(item => `${item.quantity} × ${escapeHtml(item.name)} <span>(${formatMoney(item.price * item.quantity)})</span>`).join('<br>');
      const status = ['new', 'preparing', 'ready', 'completed', 'cancelled'].includes(order.status) ? order.status : 'new';
      return `<article class="order-card"><div class="order-card-top"><div><h4>${escapeHtml(order.orderNumber)} <span class="order-status ${escapeHtml(status)}">${escapeHtml(status)}</span></h4><div class="order-meta">${escapeHtml(order.customerName)}${order.customerPhone ? ` · ${escapeHtml(order.customerPhone)}` : ''} · ${escapeHtml(order.tableCode || 'Counter')} · ${escapeHtml(formatDate(order.createdAt))}</div></div><strong class="order-total">${formatMoney(order.total)}</strong></div><div class="order-lines">${lines}${order.notes ? `<br><strong>Note:</strong> ${escapeHtml(order.notes)}` : ''}</div><div class="order-bottom"><span class="order-meta">${Number(order.serviceChargePct)}% service charge · ${escapeHtml(order.channel)}</span><div class="order-actions"><label class="sr-only" for="status-${escapeHtml(order.id)}">Order status</label><select id="status-${escapeHtml(order.id)}" data-order-status data-order-id="${escapeHtml(order.id)}"><option value="new" ${status === 'new' ? 'selected' : ''}>New</option><option value="preparing" ${status === 'preparing' ? 'selected' : ''}>Preparing</option><option value="ready" ${status === 'ready' ? 'selected' : ''}>Ready</option><option value="completed" ${status === 'completed' ? 'selected' : ''}>Completed</option><option value="cancelled" ${status === 'cancelled' ? 'selected' : ''}>Cancelled</option></select></div></div></article>`;
    }).join('')}</div>` : emptyPanel('No orders yet. Once guests order from your approved cafe listing or table QR, they will appear here.')}`;
    return;
  }
  if (state.ownerTab === 'menu') {
    const editing = portal.menu.find(item => item.id === state.editingMenuId);
    container.innerHTML = `<div class="workspace-heading"><div><h3>Your menu</h3><p>Add items, update prices and mark dishes sold out instantly.</p></div><span class="status-pill status-neutral">${portal.menu.length} ITEMS</span></div><form id="owner-menu-form" class="form-panel"><h4>${editing ? 'Edit menu item' : 'Add a menu item'}</h4><div class="form-grid"><label>Item name<input name="name" required minlength="2" maxlength="100" value="${escapeHtml(editing?.name || '')}" placeholder="Ceylon flat white"></label><label>Category<input name="category" required maxlength="50" value="${escapeHtml(editing?.category || 'Coffee & Espresso')}" placeholder="Coffee & Espresso"></label><label>Price (LKR)<input name="price" type="number" required min="0" max="1000000" step="1" value="${editing ? Number(editing.price) : ''}" placeholder="850"></label><label>Photo URL <span class="field-optional">optional · HTTPS</span><input name="photoUrl" type="url" value="${escapeHtml(editing?.photoUrl || '')}" placeholder="https://…"></label><label class="form-full">Description<textarea name="description" maxlength="600" rows="2" placeholder="A short description for guests">${escapeHtml(editing?.description || '')}</textarea></label></div><div class="qr-table-actions"><button class="button button-primary button-small" type="submit">${editing ? 'Save changes' : 'Add to menu'}</button>${editing ? '<button class="button button-outline button-small" type="button" data-action="cancel-menu-edit">Cancel edit</button>' : ''}</div></form>${portal.menu.length ? `<div class="menu-list">${portal.menu.map(item => `<article class="menu-row"><div class="menu-item-main"><div class="menu-thumb">${safeExternalImage(item.photoUrl) ? `<img data-fallback src="${escapeHtml(item.photoUrl)}" alt="" loading="lazy">` : ''}</div><div><div class="menu-category-label">${escapeHtml(item.category)}</div><h4>${escapeHtml(item.name)}</h4><p>${escapeHtml(item.description || 'No description added.')}</p><div class="menu-row-price">${formatMoney(item.price)}</div></div></div><div class="menu-row-actions"><span class="stock-state ${item.inStock ? '' : 'sold-out'}">${item.inStock ? 'In stock' : 'Sold out'}</span><button class="small-control" type="button" data-action="toggle-stock" data-item="${escapeHtml(item.id)}">${item.inStock ? 'Mark sold out' : 'Restock'}</button><button class="small-control" type="button" data-action="edit-menu" data-item="${escapeHtml(item.id)}">Edit</button><button class="small-control danger" type="button" data-action="delete-menu" data-item="${escapeHtml(item.id)}">Delete</button></div></article>`).join('')}</div>` : emptyPanel('Your menu is ready for its first item. Add dishes above so guests know what to order.')}`;
    setImageFallbacks(container);
    return;
  }
  if (state.ownerTab === 'tables') {
    const editing = portal.tables.find(table => table.id === state.editingTableId);
    const baseUrl = window.location.origin;
    const tablesHtml = portal.tables.length ? `<div class="table-grid">${portal.tables.map(table => {
      const qrUrl = `${baseUrl}/?cafe=${encodeURIComponent(portal.cafe.id)}&table=${encodeURIComponent(table.code)}`;
      const qrImage = `/api/qr.svg?text=${encodeURIComponent(qrUrl)}`;
      return `<article class="qr-table-card"><div><span class="tiny-label">TABLE QR</span><h4>${escapeHtml(table.code)}${table.zone ? ` · ${escapeHtml(table.zone)}` : ''}</h4><p>${escapeHtml(table.note || 'Scan to browse the menu and order.')}</p><div class="qr-table-actions"><a class="small-control" href="${qrImage}" download="${escapeHtml(portal.cafe.id)}-${escapeHtml(table.code)}-qr.svg">Download QR</a><button class="small-control" type="button" data-action="copy-table-link" data-link="${escapeHtml(qrUrl)}">Copy link</button><button class="small-control" type="button" data-action="edit-table" data-table="${escapeHtml(table.id)}">Edit</button><button class="small-control danger" type="button" data-action="delete-table" data-table="${escapeHtml(table.id)}">Delete</button></div></div><img src="${qrImage}" alt="QR code for ${escapeHtml(portal.cafe.name)} ${escapeHtml(table.code)}" loading="lazy"></article>`;
    }).join('')}</div>` : emptyPanel('No tables yet. Create a table below to generate its QR code.');
    container.innerHTML = `<div class="workspace-heading"><div><h3>Tables & QR codes</h3><p>Each table QR opens this cafe’s menu with the table already selected.</p></div><span class="status-pill status-neutral">${portal.tables.length} TABLES</span></div><form id="owner-table-form" class="form-panel"><h4>${editing ? `Edit ${escapeHtml(editing.code)}` : 'Add a table'}</h4><div class="form-grid"><label>Table code<input name="code" required maxlength="16" value="${escapeHtml(editing?.code || '')}" placeholder="T-03"></label><label>Zone / area<input name="zone" maxlength="60" value="${escapeHtml(editing?.zone || '')}" placeholder="Garden patio"></label><label class="form-full">Guest note<input name="note" maxlength="160" value="${escapeHtml(editing?.note || '')}" placeholder="Scan the QR to order from your seat."></label></div><div class="qr-table-actions"><button class="button button-primary button-small" type="submit">${editing ? 'Save table' : 'Create table QR'}</button>${editing ? '<button class="button button-outline button-small" type="button" data-action="cancel-table-edit">Cancel edit</button>' : ''}</div></form>${tablesHtml}`;
    return;
  }
  if (state.ownerTab === 'settings') {
    const cafe = portal.cafe;
    container.innerHTML = `<div class="workspace-heading"><div><h3>Cafe profile</h3><p>Keep your public listing accurate and let guests know when you are taking orders.</p></div></div><form id="owner-settings-form" class="form-stack"><div class="form-grid"><label>Cafe name<input name="name" required minlength="2" maxlength="100" value="${escapeHtml(cafe.name)}"></label><label>City / town<input name="city" required minlength="2" maxlength="80" value="${escapeHtml(cafe.city)}"></label><label class="form-full">Address<input name="address" required minlength="5" maxlength="180" value="${escapeHtml(cafe.address)}"></label><label>Cafe phone<input name="phone" maxlength="30" value="${escapeHtml(cafe.phone)}" placeholder="031 222 3344"></label><label>Opening hours<input name="hours" maxlength="80" value="${escapeHtml(cafe.hours)}" placeholder="8:00 AM – 10:00 PM"></label><label>Service charge (%)<input name="serviceChargePct" type="number" min="0" max="35" step="0.1" value="${Number(cafe.serviceChargePct)}"></label><label>Cover photo URL <span class="field-optional">HTTPS</span><input name="coverUrl" type="url" value="${escapeHtml(cafe.coverUrl || '')}" placeholder="https://…"></label><label class="form-full">Cafe description<textarea name="description" required minlength="10" maxlength="700" rows="3">${escapeHtml(cafe.description)}</textarea></label><label class="form-full open-toggle"><input type="checkbox" name="isOpen" ${cafe.isOpen ? 'checked' : ''}><span>Accepting orders / open now</span></label></div><button class="button button-primary" type="submit">Save cafe profile</button></form>`;
    return;
  }
  if (state.ownerTab === 'reviews') {
    const reviews = portal.reviews || [];
    container.innerHTML = `<div class="workspace-heading"><div><h3>Guest reviews</h3><p>Reviews are public. Remove spam or content that does not belong here.</p></div><span class="status-pill status-neutral">${reviews.length} REVIEWS</span></div>${reviews.length ? `<div class="review-list">${reviews.map(review => `<article class="review-card"><div class="review-card-head"><div><div class="review-author">${escapeHtml(review.author)} ${stars(review.rating)}</div><div class="review-date">${escapeHtml(formatDate(review.createdAt))}${review.highlight ? ` · ${escapeHtml(review.highlight)}` : ''}</div></div><button class="small-control danger" type="button" data-action="delete-review" data-review="${escapeHtml(review.id)}">Remove</button></div><p>${escapeHtml(review.comment)}</p></article>`).join('')}</div>` : emptyPanel('There are no guest reviews yet. Once your cafe is approved, customers can leave feedback without creating an account.')}`;
    return;
  }
  if (state.ownerTab === 'customers') {
    const customers = portal.customers || [];
    const rows = customers.map(customer => {
      const message = `Hi ${customer.name}, thanks for ordering from ${portal.cafe.name}!`;
      const wa = whatsappNumber(customer.phone);
      return `<tr><td><strong>${escapeHtml(customer.name)}</strong></td><td>${escapeHtml(displayPhone(customer.phone))}</td><td>${Number(customer.ordersCount)}</td><td>${formatMoney(customer.totalSpend)}</td><td>${escapeHtml(formatDate(customer.lastOrderAt))}</td><td>${wa ? `<a class="small-control" href="https://wa.me/${escapeHtml(wa)}?text=${encodeURIComponent(message)}" target="_blank" rel="noopener noreferrer">WhatsApp ↗</a>` : '—'}</td></tr>`;
    }).join('');
    container.innerHTML = `<div class="workspace-heading"><div><h3>Guest relationships</h3><p>Customers who shared a phone number on an order. Use contact details respectfully and only for order-related follow-up.</p></div><button class="button button-outline button-small" type="button" data-action="export-customers" ${customers.length ? '' : 'disabled'}>Export CSV</button></div>${customers.length ? `<div class="customer-table-scroll"><table class="customer-table"><thead><tr><th>Name</th><th>Phone</th><th>Orders</th><th>Spend</th><th>Last order</th><th>Contact</th></tr></thead><tbody>${rows}</tbody></table></div>` : emptyPanel('Guest contacts appear here when customers choose to provide a phone number at checkout.')}`;
  }
}

async function submitMenuForm(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const body = Object.fromEntries(form.entries());
  body.price = Number(body.price);
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    if (state.editingMenuId) {
      await api(`/api/owner/menu/${encodeURIComponent(state.editingMenuId)}`, { method: 'PUT', body });
      showToast('Menu item updated.');
    } else {
      await api('/api/owner/menu', { method: 'POST', body });
      showToast('Menu item added.');
    }
    state.editingMenuId = '';
    await refreshOwnerAndDirectory();
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
  }
}

async function submitTableForm(event) {
  event.preventDefault();
  const body = Object.fromEntries(new FormData(event.currentTarget).entries());
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    if (state.editingTableId) {
      await api(`/api/owner/tables/${encodeURIComponent(state.editingTableId)}`, { method: 'PUT', body });
      showToast('Table and QR link updated.');
    } else {
      await api('/api/owner/tables', { method: 'POST', body });
      showToast('Table QR created.');
    }
    state.editingTableId = '';
    await refreshOwnerAndDirectory();
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
  }
}

async function submitOwnerSettings(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const body = {
    name: form.get('name'), city: form.get('city'), address: form.get('address'), phone: form.get('phone'),
    hours: form.get('hours'), serviceChargePct: Number(form.get('serviceChargePct')), coverUrl: form.get('coverUrl'),
    description: form.get('description'), isOpen: form.has('isOpen')
  };
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api('/api/owner/cafe', { method: 'PATCH', body });
    await refreshOwnerAndDirectory();
    showToast('Cafe profile saved.');
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
  }
}

async function refreshOwnerAndDirectory() {
  const [directory] = await Promise.all([api('/api/cafes')]);
  state.cafes = directory.cafes || [];
  renderCityFilters();
  renderCafeCards();
  await loadOwnerPortal();
  if (state.activeCafe && state.activeCafe.id === state.ownerCafe?.id && state.ownerCafe.status === 'approved') await refreshCafeDetail();
}

async function updateOrderStatus(orderId, status, select) {
  if (!orderId) return;
  select.disabled = true;
  try {
    await api(`/api/owner/orders/${encodeURIComponent(orderId)}/status`, { method: 'PATCH', body: { status } });
    await loadOwnerPortal();
    showToast('Order status updated.');
  } catch (error) {
    showToast(error.message);
    await loadOwnerPortal();
  } finally {
    select.disabled = false;
  }
}

async function ownerAction(action, target) {
  const itemId = target.dataset.item;
  if (action === 'edit-menu') {
    state.editingMenuId = itemId;
    setOwnerTab('menu');
    $('#owner-workspace').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  if (action === 'cancel-menu-edit') {
    state.editingMenuId = '';
    renderOwnerWorkspace();
  }
  if (action === 'delete-menu') {
    if (!window.confirm('Delete this menu item?')) return;
    try {
      await api(`/api/owner/menu/${encodeURIComponent(itemId)}`, { method: 'DELETE' });
      showToast('Menu item removed.');
      await refreshOwnerAndDirectory();
    } catch (error) { showToast(error.message); }
  }
  if (action === 'toggle-stock') {
    const item = state.ownerPortal?.menu.find(menuItem => menuItem.id === itemId);
    if (!item) return;
    try {
      await api(`/api/owner/menu/${encodeURIComponent(itemId)}/stock`, { method: 'PATCH', body: { inStock: !item.inStock } });
      await refreshOwnerAndDirectory();
      showToast(item.inStock ? 'Marked as sold out.' : 'Item is back in stock.');
    } catch (error) { showToast(error.message); }
  }
  if (action === 'edit-table') {
    state.editingTableId = target.dataset.table;
    setOwnerTab('tables');
    $('#owner-workspace').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  if (action === 'cancel-table-edit') {
    state.editingTableId = '';
    renderOwnerWorkspace();
  }
  if (action === 'delete-table') {
    if (!window.confirm('Delete this table QR? Existing printed QR cards will no longer open this table.')) return;
    try {
      await api(`/api/owner/tables/${encodeURIComponent(target.dataset.table)}`, { method: 'DELETE' });
      state.editingTableId = '';
      await loadOwnerPortal();
      showToast('Table QR removed.');
    } catch (error) { showToast(error.message); }
  }
  if (action === 'delete-review') {
    if (!window.confirm('Remove this review from your cafe page?')) return;
    try {
      await api(`/api/owner/reviews/${encodeURIComponent(target.dataset.review)}`, { method: 'DELETE' });
      await refreshOwnerAndDirectory();
      showToast('Review removed.');
    } catch (error) { showToast(error.message); }
  }
  if (action === 'copy-table-link') {
    try {
      await navigator.clipboard.writeText(target.dataset.link);
      showToast('Table link copied.');
    } catch {
      showToast(target.dataset.link);
    }
  }
}

function exportCustomersCsv() {
  const customers = state.ownerPortal?.customers || [];
  const cafe = state.ownerPortal?.cafe;
  if (!customers.length || !cafe) return;
  const protect = value => {
    let safe = String(value ?? '');
    if (/^[=+\-@]/.test(safe)) safe = `'${safe}`;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const rows = [
    ['Name', 'Phone', 'Orders', 'Total spend (LKR)', 'Last order'],
    ...customers.map(customer => [customer.name, customer.phone, customer.ordersCount, customer.totalSpend, customer.lastOrderAt])
  ];
  const csv = rows.map(row => row.map(protect).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${cafe.id}-customers.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

async function logoutOwner() {
  try { await api('/api/auth/logout', { method: 'POST' }); }
  catch (error) { showToast(error.message); }
  state.ownerUser = null;
  state.ownerCafe = null;
  state.ownerPortal = null;
  state.editingMenuId = '';
  state.editingTableId = '';
  updateOwnerAccountButton();
  await showOwnerPage();
  showToast('You have signed out.');
}

async function showAdminPage() {
  showView('admin');
  $('#admin-login-card').classList.toggle('hidden', state.adminSignedIn);
  $('#admin-console').classList.toggle('hidden', !state.adminSignedIn);
  if (state.adminSignedIn) await loadAdminOverview();
}

async function submitAdminLogin(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api('/api/admin/login', { method: 'POST', body: { email: form.get('email'), password: form.get('password') } });
    event.currentTarget.reset();
    state.adminSignedIn = true;
    showToast('Administrator signed in.');
    await showAdminPage();
  } catch (error) {
    showToast(error.message);
  } finally { button.disabled = false; }
}

async function loadAdminOverview() {
  if (!state.adminSignedIn) return;
  try {
    state.adminOverview = await api('/api/admin/overview');
    renderAdminOverview();
  } catch (error) {
    if (error.message.toLowerCase().includes('administrator')) {
      state.adminSignedIn = false;
      $('#admin-console').classList.add('hidden');
      $('#admin-login-card').classList.remove('hidden');
    }
    showToast(error.message);
  }
}

function renderAdminOverview() {
  const overview = state.adminOverview;
  if (!overview) return;
  const counts = overview.counts || {};
  $('#admin-stats').innerHTML = [
    ['Pending review', counts.pending || 0], ['Approved', counts.approved || 0], ['Rejected', counts.rejected || 0], ['Suspended', counts.suspended || 0]
  ].map(([label, value]) => `<div class="stat-card"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`).join('');
  $('#admin-list').innerHTML = overview.cafes.length ? overview.cafes.map(cafe => {
    const statusClass = cafe.status === 'approved' ? 'status-approved' : cafe.status === 'rejected' || cafe.status === 'suspended' ? 'status-rejected' : '';
    const owner = cafe.owner ? `${escapeHtml(cafe.owner.name)} · ${escapeHtml(cafe.owner.email)}${cafe.owner.phone ? ` · ${escapeHtml(cafe.owner.phone)}` : ''}` : 'Demo listing · no owner account';
    const actions = cafe.isDemo ? '<span class="form-footnote">Seeded sample listing</span>' : cafe.status === 'pending'
      ? `<input type="text" maxlength="400" placeholder="Optional note to owner" data-admin-note="${escapeHtml(cafe.id)}"><button class="button button-primary button-small" type="button" data-action="admin-status" data-cafe="${escapeHtml(cafe.id)}" data-status="approved">Approve</button><button class="button button-outline button-small" type="button" data-action="admin-status" data-cafe="${escapeHtml(cafe.id)}" data-status="rejected">Reject</button>`
      : cafe.status === 'approved'
        ? `<button class="button button-outline button-small" type="button" data-action="admin-status" data-cafe="${escapeHtml(cafe.id)}" data-status="suspended">Suspend listing</button>`
        : `<button class="button button-outline button-small" type="button" data-action="admin-status" data-cafe="${escapeHtml(cafe.id)}" data-status="pending">Return to pending</button><button class="button button-primary button-small" type="button" data-action="admin-status" data-cafe="${escapeHtml(cafe.id)}" data-status="approved">Approve</button>`;
    return `<article class="admin-cafe-card"><div class="admin-cafe-head"><div><span class="status-pill ${statusClass}">${escapeHtml(cafe.status.toUpperCase())}</span><h3>${escapeHtml(cafe.name)}</h3><p>${escapeHtml(cafe.city)} · ${escapeHtml(cafe.address)} · ${cafe.menuCount} menu items</p></div><span class="review-date">${escapeHtml(formatDate(cafe.createdAt))}</span></div><p class="admin-cafe-description">${escapeHtml(cafe.description)}</p><div class="admin-owner"><strong>Owner:</strong> ${owner}${cafe.phone ? `<br><strong>Cafe phone:</strong> ${escapeHtml(cafe.phone)}` : ''}${cafe.reviewNote ? `<br><strong>Previous note:</strong> ${escapeHtml(cafe.reviewNote)}` : ''}</div><div class="admin-cafe-actions">${actions}</div></article>`;
  }).join('') : emptyPanel('No cafe listings yet. New owner registrations will show up here for approval.');
}

async function updateCafeApproval(cafeId, status, button) {
  const note = $(`[data-admin-note="${CSS.escape(cafeId)}"]`)?.value || '';
  button.disabled = true;
  try {
    await api(`/api/admin/cafes/${encodeURIComponent(cafeId)}/status`, { method: 'PATCH', body: { status, reviewNote: note } });
    await loadAdminOverview();
    const directory = await api('/api/cafes');
    state.cafes = directory.cafes || [];
    renderCityFilters();
    renderCafeCards();
    showToast(`Cafe listing ${status}.`);
  } catch (error) { showToast(error.message); }
  finally { button.disabled = false; }
}

async function logoutAdmin() {
  try { await api('/api/admin/logout', { method: 'POST' }); }
  catch (error) { showToast(error.message); }
  state.adminSignedIn = false;
  state.adminOverview = null;
  showAdminPage();
  showToast('Administrator signed out.');
}

function goExplore() {
  showView('explore');
  setQueryAddress();
}

function handleAction(action, element, event) {
  switch (action) {
    case 'explore':
      event?.preventDefault();
      goExplore();
      break;
    case 'browse':
      event?.preventDefault();
      $('#cafe-list').scrollIntoView({ behavior: 'smooth' });
      break;
    case 'owner':
      event?.preventDefault();
      showOwnerPage();
      break;
    case 'owner-login':
      event?.preventDefault();
      openAuthModal('login');
      break;
    case 'owner-signup':
      event?.preventDefault();
      openAuthModal('signup');
      break;
    case 'admin':
      event?.preventDefault();
      showAdminPage();
      break;
    case 'mobile-menu':
      $('#mobile-nav').classList.toggle('is-open');
      break;
    case 'clear-filters':
      state.selectedCity = '';
      state.searchQuery = '';
      $('#search-input').value = '';
      $('#city-filter').value = '';
      renderCityFilters();
      renderCafeCards();
      break;
    case 'open-cafe':
      openCafe(element.dataset.cafe);
      break;
    case 'back-to-directory':
      goExplore();
      break;
    case 'menu-category':
      state.activeCategory = element.dataset.category;
      renderMenuCards();
      break;
    case 'add-to-cart':
      addToCart(element.dataset.item);
      break;
    case 'checkout':
      openCheckout();
      break;
    case 'cart-plus':
      changeCartQuantity(element.dataset.item, 1);
      break;
    case 'cart-minus':
      changeCartQuantity(element.dataset.item, -1);
      break;
    case 'review-rating':
      state.reviewRating = Number(element.dataset.rating) || 5;
      $$('#review-star-picker button').forEach(button => button.classList.toggle('is-selected', Number(button.dataset.rating) <= state.reviewRating));
      break;
    case 'close-modal':
      if (element.classList.contains('modal-backdrop') && event.target !== element) return;
      closeModal(element.classList.contains('modal-backdrop') ? element : element.closest('.modal-backdrop'));
      break;
    case 'owner-refresh':
      loadOwnerPortal();
      break;
    case 'owner-logout':
      logoutOwner();
      break;
    case 'owner-tab':
      setOwnerTab(element.dataset.ownerTab);
      break;
    case 'admin-logout':
      logoutAdmin();
      break;
    case 'export-customers':
      exportCustomersCsv();
      break;
    case 'admin-status':
      updateCafeApproval(element.dataset.cafe, element.dataset.status, element);
      break;
    default:
      if (['edit-menu', 'cancel-menu-edit', 'delete-menu', 'toggle-stock', 'edit-table', 'cancel-table-edit', 'delete-table', 'delete-review', 'copy-table-link'].includes(action)) ownerAction(action, element);
  }
}

document.addEventListener('click', event => {
  const element = event.target.closest('[data-action]');
  if (element) handleAction(element.dataset.action, element, event);

  const ownerTab = event.target.closest('[data-owner-tab]');
  if (ownerTab) setOwnerTab(ownerTab.dataset.ownerTab);

  const cityPill = event.target.closest('[data-city]');
  if (cityPill && cityPill.closest('#city-pills')) {
    state.selectedCity = cityPill.dataset.city;
    $('#city-filter').value = state.selectedCity;
    renderCityFilters();
    renderCafeCards();
  }

  const authTab = event.target.closest('[data-auth-tab]');
  if (authTab) setAuthMode(authTab.dataset.authTab);
});

// Avoid treating clicks inside a modal panel as clicks on the shaded backdrop.
$$('.modal-backdrop').forEach(backdrop => backdrop.addEventListener('click', event => {
  if (event.target === backdrop) closeModal(backdrop);
}));

document.addEventListener('submit', event => {
  if (event.target.id === 'search-form') {
    event.preventDefault();
    state.searchQuery = $('#search-input').value.trim();
    state.selectedCity = $('#city-filter').value;
    renderCityFilters();
    renderCafeCards();
  } else if (event.target.id === 'owner-login-form') submitOwnerLogin(event);
  else if (event.target.id === 'owner-signup-form') submitOwnerSignup(event);
  else if (event.target.id === 'admin-login-form') submitAdminLogin(event);
  else if (event.target.id === 'checkout-form') submitCheckout(event);
  else if (event.target.id === 'review-form') submitReview(event);
  else if (event.target.id === 'owner-menu-form') submitMenuForm(event);
  else if (event.target.id === 'owner-table-form') submitTableForm(event);
  else if (event.target.id === 'owner-settings-form') submitOwnerSettings(event);
});

document.addEventListener('change', event => {
  if (event.target.id === 'city-filter') {
    state.selectedCity = event.target.value;
    renderCityFilters();
    renderCafeCards();
  }
  if (event.target.id === 'table-selector') {
    state.selectedTable = event.target.value;
    setQueryAddress(state.activeCafe?.id || '', state.selectedTable);
    if (!$('#checkout-modal').classList.contains('hidden')) renderCheckout();
  }
  if (event.target.matches('[data-order-status]')) updateOrderStatus(event.target.dataset.orderId, event.target.value, event.target);
});

window.addEventListener('popstate', () => {
  const url = new URL(window.location.href);
  const cafe = url.searchParams.get('cafe');
  if (cafe) openCafe(cafe, url.searchParams.get('table') || '');
  else showView('explore');
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    closeAllModals();
    $('#mobile-nav').classList.remove('is-open');
  }
});

async function init() {
  try {
    const [directory, ownerSession, adminSession] = await Promise.all([
      api('/api/cafes'), api('/api/auth/me'), api('/api/admin/me')
    ]);
    state.cafes = directory.cafes || [];
    state.ownerUser = ownerSession.user || null;
    state.ownerCafe = ownerSession.cafe || null;
    state.adminSignedIn = Boolean(adminSession.admin);
    updateOwnerAccountButton();
    renderCityFilters();
    renderCafeCards();
    const url = new URL(window.location.href);
    const cafeId = url.searchParams.get('cafe');
    if (cafeId) await openCafe(cafeId, url.searchParams.get('table') || '');
    else showView('explore');
    if (state.adminSignedIn) loadAdminOverview();
  } catch (error) {
    showToast(error.message || 'Could not connect to the CeylonCafe server.');
    $('#directory-count').textContent = 'Cafe directory is temporarily unavailable';
  }
}

init();
