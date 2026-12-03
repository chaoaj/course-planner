// Entry point for the Course Reference page (prerequisite map and course offering terms). It shows the plan open in
// the Course Planner in this browser (the autosave) and refreshes when the planner changes it in another tab.

import { loadCatalog } from './catalog.js';
import { loadAutosave } from './state.js';
import { renderSummary } from './views/audit.js';
import { bindMap, renderMap, redrawMap } from './views/prereq-map.js';
import { bindOfferings, renderOfferings } from './views/offerings.js';
import { escapeHtml } from './util.js';

function refresh() {
  renderSummary();
  renderMap();
  renderOfferings();
}

// WAI-ARIA tabs: click or arrow keys / Home / End.
function bindTabs() {
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const activate = (tab, focus = true) => {
    for (const other of tabs) {
      const selected = other === tab;
      other.classList.toggle('active', selected);
      other.setAttribute('aria-selected', String(selected));
      other.tabIndex = selected ? 0 : -1;
      document.getElementById(other.getAttribute('aria-controls')).hidden = !selected;
    }
    if (focus) tab.focus();
    if (tab.id === 'tab-map') redrawMap();
    try { localStorage.setItem('course-reference-tab', tab.id); } catch (error) { /* per-viewer convenience only */ }
  };
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => activate(tab));
    tab.addEventListener('keydown', (event) => {
      let next = null;
      if (event.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length];
      if (event.key === 'ArrowLeft') next = tabs[(index - 1 + tabs.length) % tabs.length];
      if (event.key === 'Home') next = tabs[0];
      if (event.key === 'End') next = tabs[tabs.length - 1];
      if (next) { event.preventDefault(); activate(next); }
    });
  });
  let saved = null;
  try { saved = localStorage.getItem('course-reference-tab'); } catch (error) { saved = null; }
  const start = tabs.find((tab) => tab.id === saved);
  if (start) activate(start, false);
}

function bindTheme() {
  const button = document.getElementById('btn-theme');
  const sync = () => {
    const dark = document.documentElement.getAttribute('data-bs-theme') === 'dark';
    button.textContent = dark ? 'Light mode' : 'Dark mode';
    button.setAttribute('aria-pressed', String(dark));
  };
  button.addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-bs-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-bs-theme', next);
    try { localStorage.setItem('course-planner-theme', next); } catch (error) { /* ignore */ }
    sync();
    redrawMap();
  });
  sync();
}

async function start() {
  try {
    await loadCatalog();
  } catch (error) {
    const box = document.getElementById('load-error');
    box.hidden = false;
    box.innerHTML = `<strong>The course data didn't load.</strong> ${escapeHtml(error.message)} Reload the page, or open it through a web server.`;
    return;
  }
  loadAutosave();
  bindMap();
  bindOfferings();
  bindTheme();
  bindTabs();
  refresh();
  // The planner in another tab saved a change: show it here too.
  window.addEventListener('storage', (event) => {
    if (event.key === 'course-planner-autosave') { loadAutosave(); refresh(); }
  });
}

start();
