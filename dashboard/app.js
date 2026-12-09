'use strict';
const { rows: board, model, as_of, watchlist_size } = window.RADAR;
const byId = id => document.getElementById(id);
const money = new Intl.NumberFormat('en-US', { style:'currency', currency:'USD', notation:'compact', maximumFractionDigits:2 });
const integer = new Intl.NumberFormat('en-US');
const cash = x => money.format(x);
const pct = x => (100*x).toFixed(1) + '%';
const escape = x => String(x).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const head = (label,value,accent=false) => '<div class="stat"><span class="label">'+escape(label)+'</span><strong class="big'+(accent?' accent':'')+'">'+escape(value)+'</strong></div>';
const facts = pairs => '<dl class="facts">'+pairs.map(([label,value]) => '<div><dt>'+escape(label)+'</dt><dd>'+escape(value)+'</dd></div>').join('')+'</dl>';
const cmpText = new Intl.Collator('en', {numeric:true,sensitivity:'base'}).compare;
if (as_of) byId('snapshot-date').textContent = 'Offline snapshot · ' + as_of;
byId('board-stats').innerHTML =
  head('Ranked protocols',integer.format(board.length))+
  (watchlist_size ? head('Watchlist coverage',watchlist_size+' / '+watchlist_size) : head('Ranked TVL',cash(board.reduce((sum,p)=>sum+p.tvl,0))))+
  head('Top expected value',board.length ? cash(board[0].expectedValue) : '—',true)+
  head('Market caps fitted',integer.format(model.regression.trainingCount));
const {regression,validation} = model;
byId('model-fit').textContent = 'A log–log fit of market cap against TVL uses ' + integer.format(regression.trainingCount) +
  ' eligible market caps. In-sample R² is ' + (regression.rSquared?.toFixed(3) ?? 'unavailable') +
  (validation.logMae === null ? '.' : '. Leave-one-out mean absolute log error is ' + validation.logMae.toFixed(3) +
  ', equivalent to a geometric average error factor of ' + validation.geometricMeanAbsoluteErrorFactor.toFixed(2) + '×.');
byId('model-button').addEventListener('click',()=>byId('model').showModal());

function choices(id, entries) {
  const select = byId(id);
  [...new Set(entries)].sort(cmpText).forEach(value => select.add(new Option(value,value)));
}
choices('category',board.map(p=>p.category));
choices('chain',board.flatMap(p=>p.chains));
const PAGE_SIZE = 8;
const fields = { q:'search', filter:'category', chain:'chain', minTvl:'min-tvl' };
let page = 0;
let sort = 'expectedValue';
let direction = -1;
function route() {
  const query = new URLSearchParams(location.search);
  const hash = new URLSearchParams(location.hash.slice(1));
  const params = hash.has('view') ? hash : query;
  if (!hash.has('view')) for (const [key,value] of hash) params.set(key,value);
  for (const [key,id] of Object.entries(fields)) byId(id).value = params.get(key) ?? '';
  const slug = params.get('detail');
  const protocol = slug ? board.find(p=>p.slug===slug) : undefined;
  byId('board-view').hidden = Boolean(protocol);
  byId('detail-view').hidden = !protocol;
  document.title = protocol ? protocol.name + ' · Launch Radar' : 'Launch Radar · DeFi watchlist';
  if (protocol) showDetail(protocol);
  else render();
}
function activeFilters() {
  const result = new URLSearchParams();
  for (const [key,id] of Object.entries(fields)) {
    const value = byId(id).value.trim();
    if (value) result.set(key,value);
  }
  return result;
}
function render() {
  const q = byId('search').value.trim().toLowerCase();
  const kind = byId('category').value;
  const chain = byId('chain').value;
  const minTvl = Number(byId('min-tvl').value) || 0;
  const filtered = board.filter(p=>(!q||p.name.toLowerCase().includes(q))&&(!kind||p.category===kind)&&(!chain||p.chains.includes(chain))&&p.tvl>=minTvl);
  filtered.sort((a,b)=>direction*(typeof a[sort]==='number' ? a[sort]-b[sort] : cmpText(a[sort],b[sort]))||a.rank-b.rank);
  page = Math.min(page,Math.max(0,Math.ceil(filtered.length/PAGE_SIZE)-1));
  const start = page*PAGE_SIZE;
  const visible = filtered.slice(start,start+PAGE_SIZE);
  byId('rows').innerHTML = visible.map(p=>
    '<tr data-slug="'+escape(p.slug)+'"><td class="rank">'+String(p.rank).padStart(2,'0')+'</td><td><button type="button" class="protocol"><span class="avatar alt'+(p.rank%4)+'" aria-hidden="true">'+escape(Array.from(p.name).slice(0,2).join('').toUpperCase())+'</span>'+escape(p.name)+'</button></td>'+
    '<td class="secondary hide-small">'+escape(p.category)+'</td><td class="hide-small">'+escape(p.chains[0]??'—')+(p.chains.length>1?'<span class="chain-overflow">+'+(p.chains.length-1)+'</span>':'')+'</td>'+
    '<td class="number">'+cash(p.tvl)+'</td><td class="number">'+cash(p.impliedValue)+'</td><td class="number odds"><span aria-hidden="true" class="odds-fill" style="--rate:'+pct(p.launchOdds)+'"></span>'+pct(p.launchOdds)+'</td><td class="number ev">'+cash(p.expectedValue)+'</td></tr>'
  ).join('') || '<tr><td colspan="8" class="empty">No protocols match these filters.</td></tr>';
  byId('range').textContent = filtered.length ? integer.format(start+1)+'–'+integer.format(start+visible.length)+' of '+integer.format(filtered.length)+' protocols' : '0 protocols';
  byId('prev').disabled = page===0;
  byId('next').disabled = start+visible.length>=filtered.length;
  document.querySelectorAll('[data-sort]').forEach(button=>{
    const key = button.dataset.sort;
    button.parentElement.removeAttribute('aria-sort');
    if (key===sort) button.parentElement.setAttribute('aria-sort',direction>0?'ascending':'descending');
    const label = button.dataset.label ?? (button.dataset.label = button.textContent);
    button.textContent = label + (key===sort ? (direction>0?' ↑':' ↓') : '');
  });
}
function showDetail(p) {
  const fit = 'ln(cap) = '+regression.intercept.toFixed(3)+(regression.slope<0?' − ':' + ')+Math.abs(regression.slope).toFixed(3)+' × ln(TVL)';
  const backUrl = viewHash(activeFilters());
  const oddsLabel = pct(p.launchOdds) + (p.cohort.total ? '' : ' · prior only');
  const observedTokens = p.cohort.total ? p.cohort.live+' of '+p.cohort.total
    : 'No observations in this cell. The displayed rate comes entirely from ' + (p.ageDays===null ? 'the category prior.' : 'its prior.');
  byId('detail-view').innerHTML =
    '<a class="back" href="'+escape(backUrl)+'">← Back to rankings</a>'+
    '<div class="hero detail-hero"><div><p class="kicker">Rank '+p.rank+' · '+escape(p.category)+'</p><h1 tabindex="-1">'+escape(p.name)+'</h1><p class="sub">'+escape(p.chains.join(' · ') || 'Chain data unavailable')+' · '+(p.ageDays===null?'Listing age unreported':integer.format(p.ageDays)+' days since listing')+'</p></div></div>'+
    '<div class="stats">'+head('Reported TVL',cash(p.tvl))+head('Model-implied cap (before odds)',cash(p.impliedValue))+head('Launch odds',oddsLabel)+head('Expected value',cash(p.expectedValue),true)+'</div>'+
    '<div class="detail-layout"><section class="panel box"><h2>Farm plan</h2><ol class="plan">'+p.farm_steps.map(step=>'<li>'+escape(step)+'</li>').join('')+'</ol></section>'+
    '<div class="stack"><section class="panel box"><h2>Valuation breakdown</h2>'+
    facts([['TVL input',cash(p.tvl)],['Log–log fit',fit],['Model-implied cap × launch odds',cash(p.impliedValue)+' × '+pct(p.launchOdds)],['Expected value',cash(p.expectedValue)]])+
    '</section><section class="panel box"><h2>Cohort evidence</h2>'+facts([
      ['Listing age band',p.ageBucket??'Unavailable'],
      ['Observed tokens',observedTokens],
      ['Prior rate',pct(p.cohortPrior)]
    ])+'<p class="note">The score uses the snapshot’s token prevalence. No launch date is estimated.</p></section></div></div>';
}
function viewHash(params) {
  params.set('view','radar');
  return '#' + params.toString();
}
function applyFilters() {
  page = 0;
  history.replaceState(null,'',viewHash(activeFilters()));
  render();
}
byId('filters').addEventListener('submit',event=>event.preventDefault());
byId('filters').addEventListener('input',applyFilters);
byId('reset').addEventListener('click',()=>{
  byId('filters').reset();
  applyFilters();
});
document.querySelectorAll('[data-sort]').forEach(button=>button.addEventListener('click',()=>{
  const key = button.dataset.sort;
  direction = sort===key ? -direction : (['rank','name','category'].includes(key)?1:-1);
  sort = key;
  page = 0;
  render();
  button.focus();
}));
byId('rows').addEventListener('click',event=>{
  const row = event.target.closest('tr[data-slug]');
  if (!row) return;
  const query = activeFilters();
  query.set('detail',row.dataset.slug);
  history.pushState(null,'',viewHash(query));
  route();
  byId('detail-view').querySelector('h1').focus();
  window.scrollTo(0,0);
});
byId('prev').addEventListener('click',()=>{page--;render()});
byId('next').addEventListener('click',()=>{page++;render()});
window.addEventListener('popstate',route);
window.addEventListener('hashchange',route);
route();
