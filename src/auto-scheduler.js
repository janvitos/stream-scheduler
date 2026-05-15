const { v4: uuidv4 } = require('uuid');

const GAME_DURATION_MIN = 150; // ~2.5 hours for a typical game

function hasTimeConflict(existingSchedules, url, newRunAt, startOffset) {
  const newStart = new Date(newRunAt);
  const newEnd = new Date(newStart.getTime() + (startOffset + GAME_DURATION_MIN) * 60 * 1000);
  for (const s of existingSchedules) {
    if (s.url !== url) continue;
    const existingStart = new Date(s.runAt);
    const existingEnd = new Date(existingStart.getTime() + (startOffset + GAME_DURATION_MIN) * 60 * 1000);
    if (newStart < existingEnd && newEnd > existingStart) return true;
  }
  return false;
}

async function runAutoScheduler(context) {
  const {
    autoScheduler,
    getM3uMemCache,
    schedules,
    saveSchedules,
    registerSchedule,
    logAutoActivity,
    refreshM3U,
    timezone
  } = context;

  logAutoActivity('info', 'Running daily check…');
  const { searchString, apiEndpoint, startOffset = 10 } = autoScheduler;

  if (!searchString || !apiEndpoint) {
    logAutoActivity('error', 'Search string or API endpoint not configured');
    return;
  }
  if (!getM3uMemCache() || !getM3uMemCache().sourceUrl) {
    logAutoActivity('error', 'M3U cache not loaded — please load M3U manually first');
    return;
  }

  if (autoScheduler.refreshBeforeRun) {
    try {
      logAutoActivity('info', 'Refreshing M3U…');
      const count = await refreshM3U();
      logAutoActivity('info', `M3U refreshed — ${count} channels loaded`);
    } catch (e) {
      logAutoActivity('error', `M3U refresh failed: ${e.message}`);
      return;
    }
  }

  const now    = new Date();
  const etDate = new Date(now.toLocaleString('en-US', { timeZone: timezone }));
  const yyyy   = etDate.getFullYear();
  const mm     = String(etDate.getMonth() + 1).padStart(2, '0');
  const dd     = String(etDate.getDate()).padStart(2, '0');
  const dateStr = `${yyyy}${mm}${dd}`;
  const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const friendlyDate = `${monthNames[etDate.getMonth()]} ${String(etDate.getDate()).padStart(2, '0')}`;

  let events;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const resp = await fetch(`${apiEndpoint}?dates=${dateStr}`, { signal: controller.signal });
    clearTimeout(timeout);
    
    if (!resp.ok) throw new Error(`HTTP error! status: ${resp.status}`);
    
    const data = await resp.json();
    events = data.events || [];
  } catch (e) {
    logAutoActivity('error', `API error: ${e.name === 'AbortError' ? 'Request timed out' : e.message}`);
    return;
  }

  const matches = events.filter(ev => {
    const competitors = ev.competitions?.[0]?.competitors || [];
    return competitors.some(c =>
      c.team?.displayName?.toLowerCase().includes(searchString.toLowerCase()) ||
      c.team?.location?.toLowerCase().includes(searchString.toLowerCase())
    );
  });

  if (matches.length === 0) {
    logAutoActivity('info', `No ${searchString} games found today (${friendlyDate})`);
    return;
  }

  const scheduledUrls = new Set();
  for (const ev of matches) {
    const gameName = ev.name;

    const gameUtc = new Date(ev.date);
    const gameEt  = new Date(gameUtc.toLocaleString('en-US', { timeZone: timezone }));
    
    // Extract game time WITHOUT offset for matching
    const gameHh  = String(gameEt.getHours()).padStart(2, '0');
    const gameMin = String(gameEt.getMinutes()).padStart(2, '0');
    const timePattern = `${gameHh}:${gameMin}`;
    const eventTime = `${yyyy}-${mm}-${dd}T${timePattern}`;
    
    // Add offset for scheduling
    gameEt.setMinutes(gameEt.getMinutes() + startOffset);
    const hh  = String(gameEt.getHours()).padStart(2, '0');
    const min = String(gameEt.getMinutes()).padStart(2, '0');
    const runAt = `${yyyy}-${mm}-${dd}T${hh}:${min}`;

    if (gameEt <= now) {
      logAutoActivity('warn', `${gameName} already started — skipping`);
      continue;
    }

    const channels = getM3uMemCache().channels || [];
    const search   = searchString.toLowerCase();
    const dateLow  = friendlyDate.toLowerCase();

    const competitors = ev.competitions?.[0]?.competitors || [];
    const opponentTeam = competitors
      .find(c => {
        const t = c.team || {};
        return ![t.displayName, t.location, t.shortDisplayName, t.name]
          .filter(Boolean)
          .some(n => n.toLowerCase().includes(search));
      })?.team || null;
    const opponentBaseNames = opponentTeam
      ? [opponentTeam.displayName, opponentTeam.location, opponentTeam.shortDisplayName, opponentTeam.name]
          .filter(Boolean).map(n => n.toLowerCase())
      : [];

    // Add word-prefix variants from displayName so e.g. "Abilene Christian Wildcats"
    // also matches channels that only include "Abilene Christian" (without the mascot).
    const opponentPrefixes = [];
    if (opponentTeam?.displayName) {
      const words = opponentTeam.displayName.toLowerCase().trim().split(/\s+/);
      for (let len = 1; len <= words.length; len++) {
        opponentPrefixes.push(words.slice(0, len).join(' '));
      }
    }

    // Also extract opponent name directly from ev.name (e.g. "Incarnate Word Cardinals at Texas Tech
    // Red Raiders") — ESPN team objects sometimes use abbreviations like "UIW" while the game name
    // always contains the full school name. Generate all word-length prefixes of that name too.
    const gameNamePrefixes = [];
    const gameNameLower = (gameName || '').toLowerCase();
    const nameSep = gameNameLower.match(/^(.+?)\s+(?:at|vs\.?)\s+(.+)$/);
    if (nameSep) {
      const [, teamA, teamB] = nameSep;
      const opFromName = teamA.includes(search) ? teamB.trim()
                       : teamB.includes(search) ? teamA.trim()
                       : null;
      if (opFromName) {
        const words = opFromName.split(/\s+/);
        for (let len = 1; len <= words.length; len++) {
          gameNamePrefixes.push(words.slice(0, len).join(' '));
        }
      }
    }

    const opponentNames = [...new Set([...opponentBaseNames, ...opponentPrefixes, ...gameNamePrefixes])];

    // Check if this game is broadcast on ESPN+ (from ESPN API broadcast info)
    const broadcastNames = ev.competitions?.[0]?.broadcasts?.flatMap(b => b.names || []) || [];
    const isESPNPlus = broadcastNames.some(n => n.toLowerCase().includes('espn+'));

    let matching;
    if (isESPNPlus) {
      // First try: ESPN channels only
      const espnChannels = channels.filter(ch => {
        const name = (ch.searchName || ch.name || '').toLowerCase();
        const group = (ch.group || '').toLowerCase();
        return name.includes('espn') || group.includes('espn');
      });
      if (espnChannels.length > 0) {
        matching = espnChannels.filter(ch => {
          const name = ch.searchName || (ch.name || '').toLowerCase();
          const hasSearch = name.includes(search);
          const hasOpponent = opponentNames.length === 0 || opponentNames.some(n => name.includes(n));
          return hasSearch && hasOpponent;
        });
      }
    }

    // Fall back to team-name matching if no ESPN channels found
    if (!matching || matching.length === 0) {
      matching = channels.filter(ch => {
        const name = ch.searchName || (ch.name || '').toLowerCase();
        const hasSearch = name.includes(search);
        const hasOpponent = opponentNames.length === 0 || opponentNames.some(n => name.includes(n));
        return hasSearch && hasOpponent;
      });
    }

    if (matching.length > 1) {
      const byOpponent = matching.filter(ch => {
        const name = ch.searchName || (ch.name || '').toLowerCase();
        return opponentNames.some(n => name.includes(n));
      });
      if (byOpponent.length > 0) matching = byOpponent;
    }

    const timedMatching = matching.filter(ch => ch.eventTime === eventTime);
    if (timedMatching.length > 0) {
      matching = timedMatching;
    } else if (matching.some(ch => ch.eventTime)) {
      logAutoActivity('warn', `Found ${gameName} but no M3U channel matched ${timePattern} on ${friendlyDate}`);
      continue;
    }

    if (matching.length === 0) {
      logAutoActivity('warn', `Found ${gameName} but no M3U channel matched ${searchString} on ${friendlyDate}`);
      continue;
    }

    const schedRunAt = runAt;

    // Find first available channel not already claimed this run and not time-conflicted
    const ch = matching.find(c =>
      !scheduledUrls.has(c.url) &&
      !hasTimeConflict(schedules, c.url, schedRunAt, startOffset)
    ) ?? matching[0];
   if (scheduledUrls.has(ch.url)) {
      logAutoActivity('info', `${gameName} already scheduled — skipping duplicate`);
      continue;
    }

    // Check if this channel is already scheduled in the DB
    if (schedules.some(s => s.url === ch.url)) {
      logAutoActivity('info', `${gameName} already scheduled — skipping duplicate`);
      continue;
    }

    const s = {
      id:            uuidv4(),
      name:          ch.name,
      url:           ch.url,
      logo:          ch.logo || null,
      scheduleType:  'once',
      runAt:         schedRunAt,
      preferredSlot: autoScheduler.preferredSlot || null,
      enabled:       true,
      createdAt:     new Date().toISOString(),
      lastRun:       null
    };
    schedules.push(s);
    scheduledUrls.add(ch.url);
    saveSchedules();
    registerSchedule(s);
    const h24 = parseInt(hh, 10);
    const fmtTime = `${h24 % 12 || 12}:${min} ${h24 >= 12 ? 'PM' : 'AM'}`;
    logAutoActivity('success', `Scheduled ${gameName} at ${fmtTime} (+${startOffset} min)`);
  }
}

module.exports = { runAutoScheduler };
