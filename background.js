chrome.runtime.onInstalled.addListener(() => {
  console.info('Discord Auto Quest extension installed');
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'getVersion') {
    const manifest = chrome.runtime.getManifest();
    sendResponse({ version: manifest.version });
    return false;
  } else if (request.action === 'executeQuestCode') {
    if (sender.tab && sender.tab.id) {
      const manifest = chrome.runtime.getManifest();
      chrome.scripting.executeScript({
        target: { tabId: sender.tab.id },
        func: (version) => { window.__QUEST_VERSION = version; },
        args: [manifest.version],
        world: 'MAIN'
      }).then(() => {
        return chrome.scripting.executeScript({
          target: { tabId: sender.tab.id },
          files: ['quest-code.js'],
          world: 'MAIN'
        });
      }).then(() => {
        sendResponse({ success: true });
      }).catch((error) => {
        console.error('Error injecting quest code:', error);
        sendResponse({ success: false, error: error.message });
      });
      return true;
    } else {
      sendResponse({ success: false, error: 'No tab ID found' });
      return false;
    }
  } else if (request.action === 'discordSaysFetch') {
    handleDiscordSaysFetch(request).then(sendResponse).catch((error) => {
      sendResponse({ ok: false, status: 0, error: error?.message || String(error) });
    });
    return true;
  }
});

async function handleDiscordSaysFetch({ url, body, headers, applicationId, activityReferrer }) {
  const ruleId = Math.floor(Math.random() * 900000) + 1000;
  const requestHeaders = [
    {
      header: 'User-Agent',
      operation: 'set',
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Discord/1.0.0 Chrome/120.0.0.0 Electron/28.0.0 Safari/537.36'
    }
  ];
  if (applicationId) {
    requestHeaders.push({ header: 'Origin', operation: 'set', value: `https://${applicationId}.discordsays.com` });
  }
  if (activityReferrer) {
    requestHeaders.push({ header: 'Referer', operation: 'set', value: activityReferrer });
  }

  try {
    if (applicationId && chrome.declarativeNetRequest?.updateSessionRules) {
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [ruleId],
        addRules: [{
          id: ruleId,
          priority: 2,
          action: { type: 'modifyHeaders', requestHeaders },
          condition: { urlFilter: `||${applicationId}.discordsays.com/` }
        }]
      }).catch(() => {});
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body)
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  } finally {
    if (applicationId && chrome.declarativeNetRequest?.updateSessionRules) {
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => {});
    }
  }
}
