(function() {
  'use strict';

  function waitForWebpack(callback) {
    const checkInterval = 100;
    const maxAttempts = 100;
    let attempts = 0;

    const check = () => {
      if (attempts >= maxAttempts) return;

      if (typeof window.webpackChunkdiscord_app === 'undefined') {
        attempts++;
        setTimeout(check, checkInterval);
        return;
      }

      try {
        const originalJQuery = window.$;
        delete window.$;

        const webpackRequire = window.webpackChunkdiscord_app.push([[Symbol()], {}, (require) => require]);
        window.webpackChunkdiscord_app.pop();

        if (originalJQuery) window.$ = originalJQuery;

        if (!webpackRequire || !webpackRequire.c || Object.keys(webpackRequire.c).length < 10) {
          attempts++;
          setTimeout(check, checkInterval);
          return;
        }

        callback(webpackRequire);
      } catch (error) {
        attempts++;
        setTimeout(check, checkInterval);
      }
    };

    check();
  }

  function findModule(webpackRequire, filter) {
    for (const module of Object.values(webpackRequire.c)) {
      if (module?.exports) {
        const exports = module.exports;
        if (exports.A && filter(exports.A)) return exports.A;
        if (exports.Ay && filter(exports.Ay)) return exports.Ay;
        if (exports.ZP && filter(exports.ZP)) return exports.ZP;
        if (filter(exports)) return exports;
      }
    }
    return null;
  }

  function sendUpdate(type, data) {
    window.postMessage({
      prefix: 'DISCORD_QUEST_COMPLETER',
      type: type,
      data: data
    }, '*');
  }

  async function runQuestCode(webpackRequire) {
    try {
      const version = window.__QUEST_VERSION || 'unknown';
      if ('__QUEST_VERSION' in window) {
        try { delete window.__QUEST_VERSION; } catch (e) {}
      }
      console.info(`Discord Auto Quest: Initializing... (v${version})`);

      const stores = loadStores(webpackRequire);
      if (!stores) return;

      const activeQuests = getActiveQuests(stores.QuestsStore);
      if (activeQuests.length === 0) {
        console.info("Discord Auto Quest: You don't have any uncompleted active quests!");
        return;
      }

      console.info(`Discord Auto Quest: Found ${activeQuests.length} uncompleted quest(s).`);
      await Promise.allSettled(activeQuests.map(quest => ensureEnrolled(quest, stores.api)));

      const questStates = activeQuests.map(quest => initializeQuestState(quest));

      sendUpdate('QUEST_LIST', questStates.map(state => ({
        id: state.quest.id,
        name: state.questName,
        progress: Math.floor(state.currentProgress),
        target: state.secondsNeeded,
        completed: state.completed
      })));

      await Promise.allSettled(questStates.map(async (state) => {
        if (state.taskType === "ACHIEVEMENT_IN_ACTIVITY" || state.taskType.includes("ACHIEVEMENT")) {
          await processAchievementActivityQuest(state, stores);
          return;
        }

        while (!state.completed && !state.failed) {
          const isVideo = state.taskType.includes("VIDEO");

          if (isVideo) {
            await processVideoStep(state, stores.api);
            if (!state.completed) await new Promise(r => setTimeout(r, 1000 + (Math.random() * 500)));
          } else {
            await processHeartbeatStep(state, stores);
            if (!state.completed && !state.failed) await new Promise(r => setTimeout(r, 20000 + (Math.random() * 2000)));
          }
        }

        if (state.failed && !state.completed && resolveActivityAppIds(state.quest, state.taskType).length > 0) {
          state.failed = false;
          await processAchievementActivityQuest(state, stores);
        }
      }));
    } catch (error) {
      console.warn('Discord Auto Quest: Unexpected error:', error);
    }
  }

  const SUPPORTED_TASKS = [
    "WATCH_VIDEO",
    "WATCH_VIDEO_ON_MOBILE",
    "PLAY_ON_DESKTOP",
    "PLAY_ON_DESKTOP_V2",
    "STREAM_ON_DESKTOP",
    "PLAY_ACTIVITY",
    "PLAY_ON_XBOX",
    "PLAY_ON_PLAYSTATION",
    "ACHIEVEMENT_IN_ACTIVITY"
  ];

  function getActiveQuests(QuestsStore) {
    return [...QuestsStore.quests.values()].filter(quest => {
      const isExpired = new Date(quest.config.expiresAt).getTime() <= Date.now();
      const isCompleted = !!quest.userStatus?.completedAt;
      const taskConfig = quest.config.taskConfig ?? quest.config.taskConfigV2;
      const hasAnyTask = Object.keys(taskConfig?.tasks ?? {}).length > 0;
      
      return !isCompleted && !isExpired && hasAnyTask;
    });
  }

  async function ensureEnrolled(quest, api) {
    if (quest.userStatus?.enrolledAt) return;
    for (const location of [11, 12]) {
      try {
        await api.post({
          url: `/quests/${quest.id}/enroll`,
          body: {
            location,
            is_targeted: false,
            metadata_raw: null,
            metadata_sealed: null,
            traffic_metadata_raw: quest.trafficMetadataRaw ?? null,
            traffic_metadata_sealed: quest.trafficMetadataSealed ?? null
          }
        });
        console.info(`Discord Auto Quest: Auto-enrolled "${quest.config.messages.questName}".`);
        return;
      } catch (err) {
        if ([400, 401, 403, 404, 409, 410].includes(err?.status ?? err?.statusCode)) break;
      }
    }
  }

  function initializeQuestState(quest) {
    const taskConfig = quest.config.taskConfig ?? quest.config.taskConfigV2;
    const tasks = taskConfig?.tasks ?? {};
    const taskType = SUPPORTED_TASKS.find(type => tasks[type] != null) || Object.keys(tasks)[0];
    
    const taskData = tasks[taskType];
    const secondsNeeded = taskData?.target ?? 1;
    const currentProgress = quest.userStatus?.progress?.[taskType]?.value ?? quest.userStatus?.streamProgressSeconds ?? 0;

    return {
      quest,
      taskType,
      secondsNeeded,
      currentProgress,
      completed: currentProgress >= secondsNeeded,
      failed: false,
      failures: 0,
      enrolledAt: quest.userStatus?.enrolledAt ? new Date(quest.userStatus.enrolledAt).getTime() : Date.now(),
      questName: quest.config.messages.questName
    };
  }

  function loadStores(webpackRequire) {
    try {
      const QuestsStore = findModule(webpackRequire, m => m.__proto__?.getQuest);
      const ChannelStore = findModule(webpackRequire, m => m.__proto__?.getAllThreadsForParent);
      const GuildChannelStore = findModule(webpackRequire, m => m.getSFWDefaultChannel);
      const api = findModule(webpackRequire, m => m.Bo?.get || m.tn?.get);

      if (!QuestsStore || !api) return null;

      return { QuestsStore, ChannelStore, GuildChannelStore, api: api.Bo || api.tn || api };
    } catch (error) {
      return null;
    }
  }

  const notifyUI = (quest, progress, target, completed) => {
    sendUpdate('QUEST_UPDATE', { id: quest.id, name: quest.config.messages.questName, progress, target, completed });
  };

  async function processVideoStep(state, api) {
    const { quest, secondsNeeded, currentProgress } = state;
    const speed = 1;
    
    const nextTime = Math.min(secondsNeeded, currentProgress + speed + Math.random());
    
    try {
      const res = await api.post({ url: `/quests/${quest.id}/video-progress`, body: { timestamp: nextTime } });
      state.currentProgress = nextTime;
      notifyUI(quest, Math.floor(state.currentProgress), secondsNeeded, false);

      if (res.body.completed_at !== null || state.currentProgress >= secondsNeeded) {
        state.completed = true;
        notifyUI(quest, secondsNeeded, secondsNeeded, true);
        await api.post({ url: `/quests/${quest.id}/video-progress`, body: { timestamp: secondsNeeded } });
      }
    } catch (error) {}
  }

  async function processHeartbeatStep(state, stores) {
    const { api, ChannelStore, GuildChannelStore } = stores;
    const { quest, taskType, secondsNeeded } = state;

    let channelId = ChannelStore?.getSortedPrivateChannels()[0]?.id;
    if (!channelId && GuildChannelStore) {
      const guilds = Object.values(GuildChannelStore.getAllGuilds());
      const voice = guilds.find(g => g?.VOCAL?.length > 0);
      if (voice) channelId = voice.VOCAL[0].channel.id;
    }

    const streamKey = channelId ? `call:${channelId}:1` : `call:${quest.id}:1`;
    const appId = resolveActivityAppIds(quest, taskType)[0];
    const isDesktopPlay = taskType === 'PLAY_ON_DESKTOP' || taskType === 'PLAY_ON_DESKTOP_V2';
    const body = isDesktopPlay && appId
      ? { application_id: String(appId), terminal: false }
      : { stream_key: streamKey, ...(appId ? { application_id: String(appId) } : {}), terminal: false };

    try {
      const response = await api.post({
        url: `/quests/${quest.id}/heartbeat`,
        body
      });

      const serverProgress = response.body?.progress?.[taskType]?.value ?? 0;
      state.failures = 0;
      state.currentProgress = serverProgress;
      notifyUI(quest, Math.floor(state.currentProgress), secondsNeeded, state.currentProgress >= secondsNeeded);

      if (state.currentProgress >= secondsNeeded) {
        await api.post({
          url: `/quests/${quest.id}/heartbeat`,
          body: { ...body, terminal: true }
        });
        state.completed = true;
        notifyUI(quest, secondsNeeded, secondsNeeded, true);
      }
    } catch (error) {
      state.failures = (state.failures || 0) + 1;
      console.warn(`Discord Auto Quest: Heartbeat failed for "${state.questName}" (${taskType}, attempt ${state.failures}):`, error?.status || error?.message || error);
      if (state.failures >= 3) state.failed = true;
    }
  }

  function resolveActivityAppIds(quest, taskType) {
    const ids = [];
    const pushId = (id) => {
      if (id && typeof id === 'string' && !ids.includes(id)) ids.push(id);
    };
    const taskConfig = quest.config.taskConfig ?? quest.config.taskConfigV2;
    const tasks = taskConfig?.tasks || {};

    if (taskType && Array.isArray(tasks[taskType]?.applications)) {
      tasks[taskType].applications.forEach(app => pushId(app?.id));
    }
    Object.values(tasks).forEach(t => {
      if (Array.isArray(t?.applications)) t.applications.forEach(app => pushId(app?.id));
    });
    pushId(taskConfig?.developerApplicationId ?? taskConfig?.developer_application_id);
    pushId(quest.config?.application?.id);
    return ids;
  }

  function discordSaysFetch(payload) {
    return new Promise((resolve) => {
      const requestId = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
      const timer = setTimeout(() => {
        window.removeEventListener('message', onMessage);
        resolve({ ok: false, status: 0, error: 'Bridge timeout' });
      }, 15000);

      function onMessage({ source, data }) {
        if (source !== window || data?.prefix !== 'DISCORD_QUEST_COMPLETER' || data?.type !== 'DISCORD_SAYS_RESPONSE' || data?.requestId !== requestId) return;
        clearTimeout(timer);
        window.removeEventListener('message', onMessage);
        resolve(data.data);
      }

      window.addEventListener('message', onMessage);
      window.postMessage({ prefix: 'DISCORD_QUEST_COMPLETER', type: 'DISCORD_SAYS_FETCH', requestId, data: payload }, '*');
    });
  }

  async function authorizeActivityOAuth(api, applicationId) {
    const attempts = [
      { scope: 'identify applications.commands applications.entitlements', integration_type: 1 },
      { scope: 'identify applications.commands', integration_type: 1 },
      { scope: 'identify applications.commands', integration_type: 0 },
      { scope: 'identify', integration_type: 0 }
    ];
    let lastErr = '';
    for (const attempt of attempts) {
      try {
        const query = new URLSearchParams({ response_type: 'code', client_id: applicationId, scope: attempt.scope, state: '' });
        const res = await api.post({
          url: `/oauth2/authorize?${query.toString()}`,
          body: {
            permissions: '0',
            authorize: true,
            integration_type: attempt.integration_type,
            location_context: { guild_id: '10000', channel_id: '10000', channel_type: 10000 }
          }
        });
        const location = res?.body?.location;
        if (location) {
          const code = new URL(location).searchParams.get('code');
          if (code) return { code, error: '' };
        }
        lastErr = 'no location/code in response';
      } catch (e) {
        if ((e?.body?.code ?? e?.code) === 50165) throw e;
        lastErr = `HTTP ${e?.status ?? e?.statusCode ?? 0}: ${e?.body?.message ?? e?.message ?? 'unknown'}`;
      }
    }
    return { code: null, error: lastErr };
  }

  async function getActivityReferrer(api, applicationId) {
    const referrer = new URL(`https://${applicationId}.discordsays.com/`);
    referrer.searchParams.set('instance_id', 'example-cl-instance');
    referrer.searchParams.set('platform', 'desktop');
    try {
      const res = await api.post({ url: `/applications/${applicationId}/proxy-tickets`, body: {} });
      if (res?.body?.ticket) referrer.searchParams.set('discord_proxy_ticket', res.body.ticket);
    } catch (err) {
      if ((err?.body?.code ?? err?.code) === 50165) throw err;
    }
    return referrer.toString();
  }

  async function processAchievementActivityQuest(state, stores) {
    const { api, ChannelStore, GuildChannelStore, QuestsStore } = stores;
    const { quest, taskType, secondsNeeded, questName } = state;
    const candidateIds = resolveActivityAppIds(quest, taskType);
    const primaryAppId = candidateIds[0] || '';
    console.info(`Discord Auto Quest: Starting Launch Quest "${questName}" (apps: ${candidateIds.join(', ') || 'none'})`);

    let channelId = ChannelStore?.getSortedPrivateChannels()[0]?.id;
    if (!channelId && GuildChannelStore) {
      const voice = Object.values(GuildChannelStore.getAllGuilds()).find(g => g?.VOCAL?.length > 0);
      if (voice) channelId = voice.VOCAL[0].channel.id;
    }
    const streamKey = channelId ? `call:${channelId}:1` : `call:${quest.id}:1`;

    // 1. Try heartbeat first
    if (primaryAppId) {
      let failCount = 0;
      while (state.currentProgress < secondsNeeded && !state.completed) {
        try {
          const res = await api.post({
            url: `/quests/${quest.id}/heartbeat`,
            body: { stream_key: streamKey, application_id: String(primaryAppId), terminal: false }
          });
          const next = res?.body?.progress?.[taskType]?.value ?? res?.body?.progress?.ACHIEVEMENT_IN_ACTIVITY?.value;
          if (typeof next !== 'number' || next <= state.currentProgress) break;

          state.currentProgress = next;
          failCount = 0;
          notifyUI(quest, Math.floor(state.currentProgress), secondsNeeded, state.currentProgress >= secondsNeeded);

          if (state.currentProgress >= secondsNeeded) {
            await api.post({
              url: `/quests/${quest.id}/heartbeat`,
              body: { stream_key: streamKey, application_id: String(primaryAppId), terminal: true }
            }).catch(() => {});
            state.completed = true;
            notifyUI(quest, secondsNeeded, secondsNeeded, true);
            console.info(`Discord Auto Quest: Launch Quest "${questName}" completed via heartbeat!`);
            return;
          }
          await new Promise(r => setTimeout(r, 19000 + Math.random() * 3000));
        } catch (err) {
          failCount++;
          const status = err?.status ?? err?.statusCode;
          if ([400, 401, 403, 404, 409, 410].includes(status) || failCount >= 3) break;
          await new Promise(r => setTimeout(r, 19000 + Math.random() * 3000));
        }
      }
    }

    // 2. Fallback: OAuth2 + Discord Says bypass
    let lastError = '';
    for (const applicationId of candidateIds) {
      if (!/^\d+$/.test(applicationId)) continue;

      let preGrantIds;
      try {
        const tokensRes = await api.get({ url: '/oauth2/tokens' });
        const existing = Array.isArray(tokensRes?.body) ? tokensRes.body : [];
        preGrantIds = new Set(existing.filter(t => t?.application?.id === applicationId).map(t => t.id));
      } catch (e) {
        lastError = 'Failed to list OAuth2 tokens';
        continue;
      }

      let authorizationStarted = false;
      try {
        const { code: authCode, error: oauthErr } = await authorizeActivityOAuth(api, applicationId);
        authorizationStarted = true;
        if (!authCode) {
          lastError = `OAuth2 authorize failed for ${applicationId} (${oauthErr || 'no code'})`;
          continue;
        }

        const activityReferrer = await getActivityReferrer(api, applicationId);
        const makeHeaders = (token) => ({
          'Content-Type': 'application/json',
          'X-Auth-Token': token,
          'X-Discord-Quest-ID': quest.id
        });

        let token = '';
        for (const endpoint of [`https://${applicationId}.discordsays.com/.proxy/acf/authorize`, `https://${applicationId}.discordsays.com/.proxy/api/authorize`]) {
          const authRes = await discordSaysFetch({
            url: endpoint,
            body: { code: authCode },
            headers: makeHeaders(''),
            applicationId,
            activityReferrer
          });
          if (authRes?.ok && (authRes.data?.token || authRes.data?.access_token)) {
            token = authRes.data.token || authRes.data.access_token;
            break;
          }
          lastError = `discordsays authorize HTTP ${authRes?.status || 0} (${authRes?.error || 'no token'})`;
        }

        let progressSent = false;
        if (token) {
          for (const endpoint of [`https://${applicationId}.discordsays.com/.proxy/acf/quest/progress`, `https://${applicationId}.discordsays.com/.proxy/api/quest/progress`]) {
            const progRes = await discordSaysFetch({
              url: endpoint,
              body: { quest_id: quest.id, progress: Math.max(1, secondsNeeded) },
              headers: makeHeaders(token),
              applicationId,
              activityReferrer
            });
            if (progRes?.ok) {
              progressSent = true;
              break;
            }
            lastError = `discordsays progress HTTP ${progRes?.status || 0} (${progRes?.error || 'failed'})`;
          }
        }

        const checkAttempts = progressSent ? 3 : 1;
        for (let i = 0; i < checkAttempts; i++) {
          if (i > 0) await new Promise(r => setTimeout(r, 1500));
          const meRes = await api.get({ url: '/quests/@me' }).catch(() => null);
          const serverQuest = (meRes?.body?.quests ?? []).find(q => q.id === quest.id);
          const storeQuest = QuestsStore.getQuest?.(quest.id);
          if (serverQuest?.user_status?.completed_at || storeQuest?.userStatus?.completedAt) {
            state.currentProgress = secondsNeeded;
            state.completed = true;
            notifyUI(quest, secondsNeeded, secondsNeeded, true);
            console.info(`Discord Auto Quest: Launch Quest "${questName}" completed via Discord Says!`);
            return;
          }
        }
      } catch (err) {
        if ((err?.body?.code ?? err?.code) === 50165) {
          console.warn(`Discord Auto Quest: Launch Quest "${questName}" blocked (code 50165: age-gated/delisted).`);
          state.failed = true;
          return;
        }
        lastError = err?.message || String(err);
      } finally {
        if (preGrantIds && authorizationStarted) {
          try {
            const afterRes = await api.get({ url: '/oauth2/tokens' });
            const after = Array.isArray(afterRes?.body) ? afterRes.body : [];
            for (const tokenInfo of after) {
              if (tokenInfo?.application?.id === applicationId && !preGrantIds.has(tokenInfo.id) && tokenInfo?.id) {
                await api.delete({ url: `/oauth2/tokens/${tokenInfo.id}` }).catch(() => {});
              }
            }
          } catch (e) {}
        }
      }
    }

    console.warn(`Discord Auto Quest: Launch Quest "${questName}" failed (${lastError || 'no successful path'}).`);
    state.failed = true;
  }

  waitForWebpack(runQuestCode);
})();
