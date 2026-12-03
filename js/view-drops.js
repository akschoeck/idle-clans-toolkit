// Item drops: pick an item that more than one enemy drops and see which enemy gets it fastest with the gear set here.
// Kill speed, damage taken and loot value come from the DPS calculator (IC.combat.calc), so the gear, boosts and
// formulas are the same as on that tab. Drop chances come from the game data's loot tables (see normLoot in data.js).
// Invocation spirits are left out: a ritual picks its spirit at random, so they cannot be chosen as a target.
IC.views.drops = {
  label: 'Item Drops',
  blurb: 'Pick an item and see the best enemies to kill for it with your gear: drops, food and profit per hour.',
  // item id -> [{ m, chance, qty (average amount per kill), min, max, w (raw weight) }] for items at least two enemies drop.
  sources() {
    const by = new Map();
    for (const m of IC.data.game.monsters) {
      if (m.event || m.zone === 'invocation') continue;
      const mine = new Map();
      for (const l of IC.combatLoot(m)) {
        if (l.id === IC.GOLD || !(l.chance > 0)) continue;
        const s = mine.get(l.id) || { m, chance: 0, qty: 0, min: Infinity, max: 0, w: 0 };
        s.chance += l.chance; s.qty += l.chance * l.avg; s.min = Math.min(s.min, l.min); s.max = Math.max(s.max, l.max); s.w += l.w || 0;
        mine.set(l.id, s);
      }
      for (const [id, s] of mine) { if (!by.has(id)) by.set(id, []); by.get(id).push(s); }
    }
    for (const [id, list] of by) if (list.length < 2) by.delete(id);
    return by;
  },
  render(el) {
    const p = IC.data.profile, D = IC.views.dps, game = IC.data.game;
    if (!p) { el.innerHTML = `<h2>Item drops</h2>${IC.ui.needUser()}`; return; }
    D.sync();
    if (!D.state.monster) D.state.monster = IC.store.get('dpsMonster', '') || game.monsters[0].key; // the gear picker ranks against it
    const gear = D.state.gear, opts = D.opts(), L = IC.levels;
    const by = this.sources();
    const choices = [...by.keys()].sort((a, b) => IC.itemName(a).localeCompare(IC.itemName(b)));
    if (!choices.length) { el.innerHTML = '<h2>Item drops</h2><p class="muted">The game data lists no item that more than one enemy drops.</p>'; return; }
    let item = IC.store.get('dropItem', null);
    if (!by.has(item)) item = choices[0];

    const foods = D.foods();
    const food = foods.find((f) => f.id === IC.store.get('dpsFood', null)) || foods[Math.floor(foods.length / 2)] || null;
    const foodPrice = food && !food.noTrade ? IC.useCost(food.id) : null;
    const bow = ((gear.rightHand >= 0 && game.items[gear.rightHand]) || {}).style === 5;
    const ext = L.exterminating || 1, hp = L.health || 1;

    const rows = by.get(item).map((s) => {
      const m = s.m, r = IC.combat.calc(gear, L, m, opts), lv = D.loot(m, r);
      const dropsHr = r.kills * s.chance;
      const foodHr = food ? r.takenHr / D.heal(food, r) : null, foodCost = foodHr != null && foodPrice != null ? foodHr * foodPrice : null;
      const arrowCost = D.arrowCost(r).costHr;
      return {
        s, m, r, dropsHr, itemsHr: r.kills * s.qty, hoursPer: dropsHr > 0 ? 1 / dropsHr : null, killsPer: 1 / s.chance,
        foodHr, foodCost, arrowCost, lootHr: lv.marketHr, key: lv.key, profit: lv.marketHr - (foodCost || 0) - arrowCost,
        xpHr: r.dmgHr * r.xpMult * 5, locked: m.zone === 'exterminating' && m.req > ext, assign: m.zone === 'exterminating', deadly: r.enemy.max >= hp && r.enemy.hit > 0,
      };
    });
    // The two picks leave bosses out when a normal enemy drops the item: a boss needs a key for every kill.
    // and an Exterminating enemy can only be fought while it is your assignment.
    const can = rows.filter((x) => !x.locked && x.dropsHr > 0), free = (x) => !x.m.boss && !x.assign, open = can.some(free) ? can.filter(free) : can;
    const fastest = open.slice().sort((a, b) => b.dropsHr - a.dropsHr)[0] || null;
    const richest = open.slice().sort((a, b) => b.profit - a.profit)[0] || null;
    const it = game.items[item] || {}, ask = it.noTrade ? null : IC.buyCost(item), sell = IC.sellValue(item);
    const multi = rows.some((x) => x.s.max > 1);
    const gearR = (fastest || rows[0]).r;
    const stat = (label, value, sub) => `<div class="card stat"><div class="label">${label}</div><div class="value">${value}</div><div class="muted small">${sub}</div></div>`;

    el.innerHTML = `<h2>Item drops</h2>
      ${IC.ui.ironNote('food, arrows and keys you use up are costed at what the game shop would have paid you for them (or the gold shop price, where it sells them), and loot is valued at game shop prices.')}
      <p class="muted">Pick an item that more than one enemy drops. The table ranks those enemies for ${esc(p.username)} with the gear on the left, which starts from what is worn; click any piece to try another.</p>
      <div class="controls">
        <label>Item <select id="xItem">${choices.map((id) => `<option value="${id}" ${id === item ? 'selected' : ''}>${esc(IC.itemName(id))} (${by.get(id).length} enemies)</option>`).join('')}</select></label>
        <label title="Used for the food eaten and its cost. Shared with the DPS Calculator tab.">Food <select id="xFood">${foods.map((f) => { const pr = f.noTrade ? null : IC.useCost(f.id); return `<option value="${f.id}" ${food && f.id === food.id ? 'selected' : ''}>${esc(IC.itemName(f.id))} (heals ${fmt.int(f.heal)}${pr == null ? '' : `, ${fmt.int(pr)} each`})</option>`; }).join('')}</select></label>
        ${IC.ui.sellModeSelect()}
      </div>
      <div class="dps-layout">
        <div class="card"><div class="dps-head"><b>Gear</b><button id="xReset" title="Re-load what you are actually wearing from the game">Reset all to worn gear</button></div><div id="xGear">${D.gearHtml(gearR)}</div></div>
        <div>
          <div class="grid">
            ${stat(IC.ui.itemLink(item), ask == null ? (it.noTrade ? 'Not tradeable' : 'No price') : `${fmt.int(ask)} gold`, `${ask == null ? '' : 'cheapest way to buy one · '}${sell ? `sells for ${fmt.int(sell.value)}${sell.src === 'shop' ? ' to the game shop' : ' after tax'}` : 'no sale value known'}`)}
            ${fastest ? stat('Fastest source', esc(IC.pretty(fastest.m.key)), `one drop every ${fmt.hours(fastest.hoursPer)} · ${fmt.dec(fastest.dropsHr, fastest.dropsHr < 10 ? 2 : 1)} drops per hour`) : stat('Fastest source', '–', 'No enemy here can be killed with this gear')}
            ${richest ? stat('Most profit while you wait', esc(IC.pretty(richest.m.key)), `<span class="${richest.profit >= 0 ? 'good' : 'bad'}">${fmt.int(richest.profit)}</span> gold per hour · one drop every ${fmt.hours(richest.hoursPer)}`) : ''}
            ${fastest && ask != null ? stat('Farming against buying', `${fmt.short(fastest.itemsHr * ask)} gold/hr`, `what the ${fmt.dec(fastest.itemsHr, fastest.itemsHr < 10 ? 2 : 1)} per hour from ${esc(IC.pretty(fastest.m.key))} would cost to buy`) : ''}
          </div>
          <div id="xT"></div>
          <p class="muted small" style="margin-top:10px">Starts on the ten best by drops per hour; click a heading to sort by anything else, and an enemy's name for its full drop table. <b>Drop chance</b> is per kill, straight from the game's loot table, the same figure the wiki shows; a kill gives at most one line of the table and often nothing. <b>Loot/hr</b> is everything the enemy drops, this item included, at the sell price chosen above${rows.some((x) => x.key) ? ', less one key per boss kill' : ''}. <b>Profit/hr</b> is that less the ${food ? esc(IC.itemName(food.id)) : 'food'} eaten${foodPrice == null ? ' (no price known, so not counted)' : ` at ${fmt.int(foodPrice)} gold each`}${bow ? ' and the arrows shot' : ''}. Food is damage taken ÷ ${food ? fmt.int(food.heal) : '?'} health a piece, a long-run average with no healing wasted. Drops per hour are averages too: a 1% drop takes 100 kills on average, but one time in three it takes more than 110. Gear, boosts and levels are the ones on the <button class="link" data-goto="dps">DPS Calculator</button> tab, and gear changed here changes there. Bosses need a key for every kill and you can normally hold only one at a time, so the fastest and most profit picks skip them when a normal enemy drops the item. Exterminating enemies can only be fought while they are your active assignment, so they are skipped the same way. Invocation spirits are not listed because a ritual picks its spirit at random. It does not check that you survive: watch the enemy's max hit against your ${hp} health.</p>
        </div>
      </div>`;

    const tags = (x) => (x === fastest ? '<span class="tag good">fastest</span>' : '') + (x === richest ? '<span class="tag good">most profit</span>' : '')
      + (x.m.boss ? `<span class="tag" title="${x.m.keyId != null ? esc(`Needs ${IC.itemName(x.m.keyId)} for every kill${x.key ? `, ${fmt.int(x.key)} gold each` : ', no price known'}`) : ''}">boss</span>` : '')
      + (x.assign ? `<span class="tag ${x.locked ? 'warn' : ''}" title="Exterminating enemies can only be fought while they are your active assignment${x.locked ? `, and this one needs Exterminating ${x.m.req}` : ''}">assignment only${x.locked ? ` · Exterminating ${x.m.req}` : ''}</span>` : '')
      + (x.deadly ? `<span class="tag warn" title="Its max hit of ${x.r.enemy.max} is at least your ${hp} health">can one-shot you</span>` : '')
      + (x.r.weak ? '<span class="tag good">weakness</span>' : '');
    const n = (v, d) => (v == null ? '<span class="muted">–</span>' : d == null ? fmt.int(v) : fmt.dec(v, d));
    IC.ui.table(el.querySelector('#xT'), {
      rows, sort: 5, limit: 10, rowClass: (x) => (x.locked ? 'locked' : ''), empty: 'No enemy drops this.',
      cols: [
        { label: 'Enemy', val: (x) => IC.pretty(x.m.key), html: (x) => `<button class="link" data-mon="${esc(x.m.key)}" title="Drop table and your stats against it">${esc(IC.pretty(x.m.key))}</button>${tags(x)}<div class="muted small">${esc(IC.pretty(x.m.zone || 'Other'))} · ${fmt.int(x.m.hp)} HP · max hit ${x.r.enemy.max}</div>` },
        { label: 'Lvl', num: true, val: (x) => x.m.lvl, html: (x) => fmt.int(x.m.lvl) },
        { label: 'Drop chance', num: true, val: (x) => x.s.chance, html: (x) => `${fmt.pct(x.s.chance, x.s.chance < 0.01 ? 3 : x.s.chance < 0.1 ? 2 : 1)}<div class="muted small">1 in ${fmt.dec(x.killsPer, x.killsPer < 20 ? 1 : 0)} kills</div>`, title: 'Chance per kill, and the average number of kills for one drop' },
        ...(multi ? [{ label: 'Amount', num: true, val: (x) => x.s.qty / x.s.chance, html: (x) => (x.s.min === x.s.max ? fmt.int(x.s.min) : `${fmt.int(x.s.min)}–${fmt.int(x.s.max)}`), title: 'How many you get in one drop' }] : [{ label: 'Kill time', num: true, val: (x) => (isFinite(x.r.secs) ? x.r.secs : null), html: (x) => (isFinite(x.r.secs) ? fmt.dec(x.r.secs, 1) + 's' : '–'), title: 'Seconds per kill including the respawn wait' }]),
        { label: 'Kills/hr', num: true, val: (x) => x.r.kills, html: (x) => fmt.int(Math.floor(x.r.kills)) },
        { label: 'Drops/hr', num: true, val: (x) => x.dropsHr, html: (x) => `<b>${fmt.dec(x.dropsHr, x.dropsHr < 1 ? 3 : x.dropsHr < 10 ? 2 : 1)}</b>${multi && x.dropsHr > 0 ? `<div class="muted small">${fmt.dec(x.itemsHr, x.itemsHr < 10 ? 2 : 0)} items</div>` : ''}`, title: 'Kills per hour × drop chance' + (multi ? ', and the number of items that comes to' : '') },
        { label: 'Time per drop', num: true, val: (x) => x.hoursPer, html: (x) => fmt.hours(x.hoursPer), title: 'Average fighting time for one drop' },
        { label: 'Food/hr', num: true, val: (x) => x.foodHr, html: (x) => n(x.foodHr, x.foodHr < 10 ? 1 : 0), title: 'Pieces of the selected food eaten per hour' },
        { label: 'Food cost/hr', num: true, val: (x) => x.foodCost, html: (x) => n(x.foodCost), title: 'Gold spent on that food per hour, at the cheapest current offer' },
        ...(bow ? [{ label: 'Arrow cost/hr', num: true, val: (x) => x.arrowCost, html: (x) => fmt.int(x.arrowCost), title: 'One arrow per shot, less your Ammo saver' }] : []),
        { label: 'Loot/hr', num: true, val: (x) => x.lootHr, html: (x) => fmt.int(x.lootHr), title: 'Value of everything it drops per hour, this item included, before food' },
        { label: 'Profit/hr', num: true, val: (x) => x.profit, html: (x) => `<b class="${x.profit >= 0 ? 'good' : 'bad'}">${fmt.int(x.profit)}</b>`, title: 'Loot per hour less food' + (bow ? ' and arrows' : '') },
        { label: 'Food per drop', num: true, val: (x) => (x.foodHr != null && x.dropsHr > 0 ? x.foodHr / x.dropsHr : null), html: (x) => (x.foodHr != null && x.dropsHr > 0 ? fmt.dec(x.foodHr / x.dropsHr, x.foodHr / x.dropsHr < 10 ? 1 : 0) : '<span class="muted">–</span>'), title: 'Pieces of food eaten, on average, for each drop: how much to bring' },
        { label: 'XP/hr', num: true, val: (x) => x.xpHr, html: (x) => fmt.short(x.xpHr), title: 'Total combat plus Health XP (5 per damage)' },
        { label: 'Your hit', num: true, val: (x) => x.r.hit, html: (x) => `${fmt.pct(x.r.hit, 0)} <span class="muted small">max ${x.r.max}</span>`, title: 'Your hit chance and max hit against it' },
      ],
    });

    const again = () => { if (IC.currentView === 'drops') this.render(el); };
    el.querySelector('#xItem').onchange = (e) => { IC.store.set('dropItem', +e.target.value); again(); };
    el.querySelector('#xFood').onchange = (e) => { IC.store.set('dpsFood', +e.target.value); again(); };
    el.querySelector('#xReset').onclick = () => D.reset(null, again);
    D.bindGear(el.querySelector('#xGear'), again);
    el.querySelector('#xT').addEventListener('click', (e) => { const b = e.target.closest('[data-mon]'); if (b) IC.views.combat.lootDialog(b.dataset.mon); });
    IC.ui.bindSellMode(el, again);
  },
};
