const assert = require('node:assert/strict');
const test = require('node:test');

const { runAutoScheduler } = require('../src/auto-scheduler');

const RealDate = Date;

function eventAt(date) {
  return {
    name: 'Cincinnati Bearcats at Texas Tech Red Raiders',
    date,
    competitions: [{
      competitors: [
        { team: { displayName: 'Texas Tech Red Raiders', location: 'Texas Tech', shortDisplayName: 'Texas Tech', name: 'Red Raiders' } },
        { team: { displayName: 'Cincinnati Bearcats', location: 'Cincinnati', shortDisplayName: 'Cincinnati', name: 'Bearcats' } }
      ],
      broadcasts: [{ names: ['ESPN+'] }]
    }]
  };
}

test('auto scheduler uses M3U eventTime to pick different same-team games', async () => {
  const fixedNow = new RealDate('2026-05-15T12:00:00Z');
  class MockDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) return new RealDate(fixedNow);
      return new RealDate(...args);
    }

    static now() {
      return fixedNow.getTime();
    }
  }

  const originalDate = global.Date;
  const originalFetch = global.fetch;
  global.Date = MockDate;
  global.fetch = async () => ({
    ok: true,
    json: async () => ({
      events: [
        eventAt('2026-05-15T18:00:00Z'),
        eventAt('2026-05-15T22:00:00Z')
      ]
    })
  });

  const schedules = [];
  const registered = [];
  const logs = [];

  try {
    await runAutoScheduler({
      autoScheduler: {
        searchString: 'Texas Tech',
        apiEndpoint: 'https://example.test/scoreboard',
        startOffset: 10,
        refreshBeforeRun: false,
        preferredSlot: null
      },
      getM3uMemCache: () => ({
        sourceUrl: 'https://example.test/list.m3u',
        channels: [
          {
            name: 'ESPN+ | Cincinnati Bearcats at Texas Tech Red Raiders',
            searchName: 'espn+ | cincinnati bearcats at texas tech red raiders',
            group: 'ESPN+',
            url: 'https://example.test/2pm-a.m3u8',
            eventTime: '2026-05-15T14:00'
          },
          {
            name: 'ESPN+ 2 | Cincinnati Bearcats at Texas Tech Red Raiders',
            searchName: 'espn+ 2 | cincinnati bearcats at texas tech red raiders',
            group: 'ESPN+',
            url: 'https://example.test/2pm-b.m3u8',
            eventTime: '2026-05-15T14:00'
          },
          {
            name: 'ESPN+ | Cincinnati Bearcats at Texas Tech Red Raiders',
            searchName: 'espn+ | cincinnati bearcats at texas tech red raiders',
            group: 'ESPN+',
            url: 'https://example.test/6pm.m3u8',
            eventTime: '2026-05-15T18:00'
          }
        ]
      }),
      schedules,
      saveSchedules: () => {},
      registerSchedule: s => registered.push(s),
      logAutoActivity: (type, message) => logs.push({ type, message }),
      refreshM3U: async () => 3,
      timezone: 'America/New_York'
    });
  } finally {
    global.Date = originalDate;
    global.fetch = originalFetch;
  }

  assert.equal(schedules.length, 2);
  assert.equal(registered.length, 2);
  assert.deepEqual(schedules.map(s => s.url), [
    'https://example.test/2pm-a.m3u8',
    'https://example.test/6pm.m3u8'
  ]);
  assert.deepEqual(schedules.map(s => s.runAt), [
    '2026-05-15T14:10',
    '2026-05-15T18:10'
  ]);
  assert.equal(logs.filter(l => l.type === 'success').length, 2);
});
