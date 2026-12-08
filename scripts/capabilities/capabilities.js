/* Finister capability menu: goal filters, search, and buttons that open the matching tool.
   The menu's content is plain HTML on the page; this file only adds the interactive parts. */
(function () {
  'use strict';
  function q(sel, root) { try { return sel ? (root || document).querySelector(sel) : null; } catch (e) { return null; } }
  function later(fn) { (window.requestAnimationFrame || setTimeout)(function () { setTimeout(fn, 60); }); }

  function openTool(item, then) {
    var d = item.dataset;
    var tab = q(d.click);
    if (tab) tab.click();
    var ex = q(d.expand);
    if (ex && 'open' in ex) ex.open = true;
    later(function () {
      var target = q(d.scroll) || q(d.focus) || tab;
      if (target) {
        var y = target.getBoundingClientRect().top + window.pageYOffset - 80;
        window.scrollTo({ top: Math.max(0, y), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        target.classList.add('fgt-cap-flash');
        setTimeout(function () { target.classList.remove('fgt-cap-flash'); }, 1500);
      }
      var f = q(d.focus);
      if (f && typeof f.focus === 'function') { try { f.focus({ preventScroll: true }); } catch (e) { f.focus(); } }
      if (then) then();
    });
  }

  function init(menu) {
    var items = Array.prototype.slice.call(menu.querySelectorAll('.fgt-cap-item'));
    var chips = Array.prototype.slice.call(menu.querySelectorAll('.fgt-cap-chip'));
    var search = menu.querySelector('.fgt-cap-search input');
    var count = menu.querySelector('.fgt-cap-count');
    var empty = menu.querySelector('.fgt-cap-empty');
    var goal = 'all';
    var controls = menu.querySelector('.fgt-cap-controls');
    if (controls) controls.hidden = false;

    function apply() {
      var text = (search && search.value || '').trim().toLowerCase();
      var shown = 0;
      items.forEach(function (it) {
        var goals = (it.dataset.goals || '').split(' ');
        var ok = (goal === 'all' || goals.indexOf(goal) !== -1) && (!text || it.textContent.toLowerCase().indexOf(text) !== -1);
        it.hidden = !ok;
        if (ok) shown++;
      });
      if (count) {
        count.textContent = 'Showing ';
        var b = document.createElement('b'); b.textContent = String(shown);
        count.appendChild(b);
        count.appendChild(document.createTextNode(' of ' + items.length));
      }
      if (empty) empty.hidden = shown !== 0;
    }

    // A small count on each goal button, so people see how much sits behind it.
    chips.forEach(function (c) {
      var g = c.dataset.goal || 'all';
      var n = g === 'all' ? items.length : items.filter(function (it) { return (it.dataset.goals || '').split(' ').indexOf(g) !== -1; }).length;
      var badge = document.createElement('span'); badge.className = 'fgt-cap-n'; badge.textContent = String(n);
      badge.setAttribute('aria-hidden', 'true');
      c.appendChild(badge);
    });
    // Staggered entrance and a soft light that follows the pointer over each card.
    items.forEach(function (it, i) {
      it.style.setProperty('--i', String(Math.min(i, 12)));
      it.addEventListener('pointermove', function (e) {
        var r = it.getBoundingClientRect();
        if (!r.width || !r.height) return;
        it.style.setProperty('--px', ((e.clientX - r.left) / r.width * 100).toFixed(1) + '%');
        it.style.setProperty('--py', ((e.clientY - r.top) / r.height * 100).toFixed(1) + '%');
      });
    });
    menu.classList.add('fgt-cap-ready');

    chips.forEach(function (c) {
      c.addEventListener('click', function () {
        goal = c.dataset.goal || 'all';
        chips.forEach(function (o) { o.setAttribute('aria-pressed', o === c ? 'true' : 'false'); });
        apply();
      });
    });
    if (search) search.addEventListener('input', apply);

    items.forEach(function (it) {
      var acts = it.querySelector('.fgt-cap-actions');
      var go = it.querySelector('.fgt-cap-go');
      var tr = it.querySelector('.fgt-cap-try');
      var can = it.dataset.click || it.dataset.scroll || it.dataset.focus;
      if (go && can) go.addEventListener('click', function () { openTool(it); });
      else if (go) go.hidden = true;
      if (tr && it.dataset.sample) tr.addEventListener('click', function () {
        openTool(it, function () { var b = q(it.dataset.sample); if (b) b.click(); });
      });
      else if (tr) tr.hidden = true;
      if (acts && ((go && !go.hidden) || (tr && !tr.hidden))) acts.hidden = false;
    });

    function fromHash(e, first) {
      var h = (first || location.hash).replace(/^#/, '');
      if (!/^cap-[a-z0-9-]+$/.test(h)) return;
      var it = document.getElementById(h);
      if (it && menu.contains(it)) { it.hidden = false; it.open = true; it.scrollIntoView({ block: 'start' }); }
    }
    window.addEventListener('hashchange', fromHash);
    apply();
    // Some pages rewrite the address bar for their own tabs before this runs, so the first
    // look uses the address the page was opened with.
    var nav = window.performance && performance.getEntriesByType ? performance.getEntriesByType('navigation')[0] : null;
    var opened = nav && nav.name ? nav.name.split('#')[1] || '' : '';
    fromHash(null, /^cap-/.test(opened) ? opened : location.hash);
  }

  function start() { Array.prototype.forEach.call(document.querySelectorAll('.fgt-cap'), init); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
