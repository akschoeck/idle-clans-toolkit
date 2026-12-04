// Settings: boosts used by the calculators, level corrections, cache.
IC.views.settings = {
  label: 'Settings',
  blurb: 'Your speed and XP boosts, ironman pricing, Local market upgrades, level corrections and cached data.',
  // Every Local market upgrade with the tier the calculators use. The tier starts as what the game reports and can be
  // changed here, per character: the game only saves a character every 20 minutes or so, and planning a purchase
  // ("what would Smelting magic 3 earn me?") needs a tier you do not own yet.
  upgradesHtml() {
    const p = IC.data.profile, over = IC.upOverrides(), INFO = IC.UPGRADE_INFO;
    const keys = [...new Set([...Object.keys(INFO), ...Object.values(IC.UPGRADE_KEYS), ...Object.keys((p && p.upgrades) || {})])]
      .filter((k) => IC.upDef(k) || (p && k in (p.upgrades || {}) && (INFO[k] || IC.upOwned(k) > 0)));
    const groups = ['Skilling', 'Combat', 'General', 'Pets'];
    const group = (k) => (INFO[k] || {}).group || 'General';
    const row = (k) => {
      const info = INFO[k] || {}, max = IC.upMax(k), tier = IC.upTier(k), owned = IC.upOwned(k), changed = k in over;
      const val = (t) => IC.upVal(k, info.per, t);
      const text = (t) => (t > 0 && info.fx ? info.fx(val(t)) : '');
      const pick = max == null ? `<input type="number" data-up="${esc(k)}" min="0" max="999" value="${tier}" style="width:80px">`
        : max === 1 ? `<select data-up="${esc(k)}"><option value="0" ${tier ? '' : 'selected'}>Not owned</option><option value="1" ${tier ? 'selected' : ''}>Owned</option></select>`
        : `<select data-up="${esc(k)}">${Array.from({ length: max + 1 }, (_, t) => `<option value="${t}" ${t === Math.min(tier, max) ? 'selected' : ''}>${t ? `Tier ${t}${info.fx && info.per ? ` (${val(t)}${k === 'offlineProgress' ? 'h' : '%'})` : ''}` : 'Not owned'}</option>`).join('')}</select>`;
      return `<tr><td>${esc(IC.upLabel(k))}${info.used ? '' : '<span class="tag" title="Shown for completeness. No calculator depends on it.">not used in the maths</span>'}
          <div class="muted small">${esc(text(tier) || (info.fx ? 'Not owned. Tier 1: ' + info.fx(val(1)) : ''))}</div></td>
        <td>${pick}${changed ? '<span class="tag warn">set by you</span>' : ''}</td>
        <td class="muted small">${p ? `Game says ${max === 1 ? (owned ? 'owned' : 'not owned') : owned ? 'tier ' + owned : 'not owned'}` : ''}</td>
        <td class="num"><button class="ghost small" data-upreset="${esc(k)}" ${changed ? '' : 'disabled'} title="Go back to what the game reports">Reset</button></td></tr>`;
    };
    const n = Object.keys(over).length;
    return `<div class="card"><h3>Local market upgrades${p ? ' for ' + esc(p.username) : ''}</h3>
      <p class="muted">${p ? 'Loaded from the game for this character. ' : 'Enter a username to load these from the game. '}Change any of them to try a tier you do not own yet, or to correct one the game has not saved yet (it only saves a character every 20 minutes or so). Your changes are kept for this character and used by every tab until you reset them.</p>
      <div class="controls"><button class="ghost" data-upreset="" ${n ? '' : 'disabled'}>Reset all to what the game reports</button>${n ? `<span class="warn small">${n} changed by you</span>` : ''}</div>
      ${groups.map((gr) => { const ks = keys.filter((k) => group(k) === gr).sort((a, b) => (!!(INFO[b] || {}).used - !!(INFO[a] || {}).used)); return ks.length ? `<h4 style="margin:10px 0 2px">${gr}</h4><div class="tablewrap"><table><tbody>${ks.map(row).join('')}</tbody></table></div>` : ''; }).join('')}
      <p class="muted small">Effects follow the game's own code where the game client holds them, and the wiki's upgrade pages otherwise; only the newest tier counts. From the game: doubling upgrades act on the task's main item, Smelting magic makes a smelt use up nothing at all (not for Astronomical and Otherworldly bars), Delicate manufacturing is 20% whatever the tier, Prestigious woodworking always pays its first tier's bonus and covers heartwood too, and Most efficient fisherman cooks its share of the whole catch, doubles included. Gloves, Guardian tools, potions and clan boosts are set in the buffs panel on the Money tab.</p></div>`;
  },
  render(el) {
    const S = IC.settings, p = IC.data.profile;
    const over = p ? IC.store.get('levels.' + p.username.toLowerCase(), {}) : {};
    el.innerHTML = `<h2>Settings</h2>
      <div class="card"><h3>Your boosts</h3>
        <p class="muted">Tools, outfits, capes, gloves, enchantments, potions, housing and clan boosts are picked in the buffs panel on the <button class="link" data-goto="money">Money</button> tab, and every calculator uses them. The two numbers here are added on top, for anything that panel does not cover (a holiday event, say). If you typed your totals here before the panel existed, set them back to 0.</p>
        <div class="controls">
          <label title="Added to the speed from the buffs panel. The boost shortens each action, so 50% gives twice the actions per hour, and the game stops at 80%.">Extra skilling speed boost <input type="number" id="sSpeed" min="0" max="${IC.SPEED_CAP}" value="${S.speedBoost}"> %</label>
          <label>Extra XP boost <input type="number" id="sXp" min="0" max="500" value="${S.xpBoost}"> %</label>
          <label><input type="checkbox" id="sPrem" ${S.premium ? 'checked' : ''}> I have premium (+${IC.data.game.settings.offlinePremium}h offline cap)</label>
          <label title="Clan upgrade: +10 percentage points of Plundering success. The game does not publish which upgrades a clan owns."><input type="checkbox" id="sGroup" ${S.groupEffort ? 'checked' : ''}> My clan has Group effort (+10% Plundering success)</label>
          <label title="Clan upgrade: the game shop pays 10% more for everything you sell to it. The game does not publish which upgrades a clan owns."><input type="checkbox" id="sOffer" ${S.offerRefuse ? 'checked' : ''}> My clan has An offer they can't refuse (+10% game shop sell price)</label>
        </div></div>
      <div class="card"><h3>Game mode${p ? ' for ' + esc(p.username) : ''}</h3>
        <p class="muted">Ironman and group ironman characters cannot buy from or sell on the player market. With ironman pricing on, every tab values what you make and loot at what the game shop pays, and only counts the gold shop as a place to buy things. ${p ? `The game says ${esc(p.username)} is ${IC.ironByGame() ? 'an <b>' + esc(IC.pretty(p.gameMode).toLowerCase()) + '</b>' : 'a <b>normal</b>'} character.` : 'Enter a username and this is read from the game.'} The choice is kept per character.</p>
        <div class="controls"><label>Prices for this character <select id="sIron">
          <option value="auto">Follow the game (${IC.ironByGame() ? 'ironman' : 'normal'})</option><option value="on">Ironman: game shop prices only</option><option value="off">Normal: player market prices</option></select></label>
          ${IC.ironman() ? '<span class="tag good">Ironman pricing is on</span>' : ''}</div></div>
      ${this.upgradesHtml()}
      ${p ? `<div class="card"><h3>Level corrections for ${esc(p.username)}</h3>
        <p class="muted">Levels are worked out from XP using the game's XP table. If one ever disagrees with the game, type the real level here. Leave blank to use the estimate.</p>
        <div class="skills">${IC.SKILLS.map((s) => `<label class="skill"><div class="row"><span class="name">${IC.skillName(s)}</span><span class="muted small">est. ${IC.levelForXp(IC.xp[s])}</span></div>
          <input type="number" data-lvl="${s}" min="1" max="${IC.MAX_LEVEL}" value="${over[s] || ''}" placeholder="auto" style="width:100%;margin-top:6px"></label>`).join('')}</div></div>` : ''}
      <div class="card"><h3>Data</h3>
        <p class="muted">Game data is cached for 12 hours and prices for 5 minutes (game config version ${esc(IC.data.game.settings.version)}).</p>
        <div class="controls"><button class="ghost" id="sClear">Clear cached data and reload</button><button class="ghost" id="sForget">Forget my username</button></div></div>`;
    const num = (id, key) => { el.querySelector(id).onchange = (e) => { S[key] = Math.max(0, +e.target.value || 0); IC.saveSettings(); }; };
    num('#sSpeed', 'speedBoost'); num('#sXp', 'xpBoost');
    el.querySelector('#sSpeed').addEventListener('change', (e) => { if (S.speedBoost > IC.SPEED_CAP) { S.speedBoost = IC.SPEED_CAP; IC.saveSettings(); e.target.value = IC.SPEED_CAP; } });
    el.querySelector('#sOffer').onchange = (e) => { S.offerRefuse = e.target.checked; IC.saveSettings(); };
    el.querySelector('#sIron').value = IC.ironSetting();
    el.querySelector('#sIron').onchange = (e) => { if (e.target.value === 'auto') IC.store.remove(IC.ironKey()); else IC.store.set(IC.ironKey(), e.target.value); this.render(el); };
    el.querySelector('#sGroup').onchange = (e) => { S.groupEffort = e.target.checked; IC.saveSettings(); };
    el.querySelector('#sPrem').onchange = (e) => { S.premium = e.target.checked; IC.saveSettings(); };
    el.querySelectorAll('[data-lvl]').forEach((i) => i.onchange = () => {
      const v = Math.round(+i.value);
      if (v >= 1 && v <= IC.MAX_LEVEL) over[i.dataset.lvl] = v; else { delete over[i.dataset.lvl]; i.value = ''; }
      IC.store.set('levels.' + p.username.toLowerCase(), over);
      IC.computeLevels();
    });
    el.querySelectorAll('[data-up]').forEach((i) => i.onchange = () => {
      const key = i.dataset.up, max = IC.upMax(key);
      let v = Math.max(0, Math.round(+i.value) || 0); if (max != null) v = Math.min(v, max);
      IC.upSet(key, v); this.render(el);
    });
    el.querySelectorAll('[data-upreset]').forEach((b) => b.onclick = () => {
      if (b.dataset.upreset) IC.upSet(b.dataset.upreset, null); else IC.store.remove(IC.upStoreKey());
      this.render(el);
    });
    el.querySelector('#sClear').onclick = () => { try { indexedDB.deleteDatabase('ic-cache'); } catch (e) { /* ignore */ } setTimeout(() => location.reload(), 150); };
    el.querySelector('#sForget').onclick = () => IC.setUser('');
  },
};
