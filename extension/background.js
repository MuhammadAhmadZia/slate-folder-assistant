import { SLATE } from './config.js';
import { refresh, badge } from './online.js';

// A click on the toolbar icon opens the side panel.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

// Only the extension's own pages may read what is saved here (such as the MehwarGPT key), never code that runs in a Slate page.
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});

// Every half hour: is there a new notification, a change of the list or a new version?
const plan = async () => { if (!await chrome.alarms.get('online')) await chrome.alarms.create('online', { delayInMinutes: 1, periodInMinutes: 30 }); await badge(); };
chrome.runtime.onInstalled.addListener(plan);
chrome.runtime.onStartup.addListener(plan);
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'online') return refresh(); });
chrome.notifications.onClicked.addListener(async (id) => {
  chrome.notifications.clear(id);
  const { notices, settings } = await chrome.storage.local.get(['notices', 'settings']), n = (notices || []).find((x) => x.id === id);
  const link = n && n.link ? n.link : /^v\d/.test(id) && settings ? settings.download : '';
  if (link) { await chrome.tabs.create({ url: link }); return; }
  const [t] = await chrome.tabs.query({ url: SLATE + '/*' });
  if (t) { await chrome.tabs.update(t.id, { active: true }); await chrome.windows.update(t.windowId, { focused: true }); } else await chrome.tabs.create({ url: SLATE + '/my/' });
});
