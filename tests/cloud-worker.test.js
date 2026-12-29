'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');

// Run the real migration and statements in memory. Delay each read until the
// next turn so concurrent polls deliberately race on the same row version.
function service(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  // Exercise the hosted migration order. An unlisted SQL file will not run on Sites.
  const migrations = path.join(__dirname, '../drizzle');
  const journal = JSON.parse(fs.readFileSync(path.join(migrations, 'meta/_journal.json'), 'utf8'));
  for (const {tag} of journal.entries) {
    db.exec(fs.readFileSync(path.join(migrations, tag + '.sql'), 'utf8'));
  }
  const env = {
    conflicts: 0,
    ASSETS: {fetch: request => new Response(new URL(request.url).pathname)},
    DB: {
      prepare(sql) {
        const statement = db.prepare(sql);
        return {bind: (...args) => ({
          async first() {
            const row = statement.get(...args);
            await new Promise(resolve => setImmediate(resolve));
            return row;
          },
          run() {
            const meta = statement.run(...args);
            if (sql.startsWith('UPDATE') && !meta.changes) env.conflicts++;
            return {meta};
          }
        })};
      }
    }
  };
  return env;
}

test('D1 polling preserves a duel through racing updates, pauses and rejoining', async t => {
  const {default: worker} = await import('../server/cloud-worker.js');
  const env = service(t);
  let now = 1_750_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const origin = 'https://example.test';
  async function post(body) {
    const request = new Request(origin + '/api/duel', {
      method: 'POST', headers: {origin, 'content-type': 'application/json'}, body: JSON.stringify(body)
    });
    const response = await worker.fetch(request, env);
    assert.equal(response.status, 200);
    const {messages} = await response.json();
    return messages;
  }
  const enter = options => post({messages: [{type: 'enter', version: 1, ...options}]});
  const poll = async ({code, token}, ...messages) => (await post({code, token, messages})).at(-1);
  assert.equal(await (await worker.fetch(new Request(origin + '/campus.bin'), env)).text(), '/campus.bin');
  assert.equal((await post({messages: [null]}))[0].type, 'error');
  const [a, lobby] = await enter({create: true, name: 'A'});
  const {code} = a;
  assert.equal(lobby.phase, 'lobby');
  const [b] = await enter({code, name: 'B'});
  assert.equal(b.id, 1);
  assert.equal((await enter({code}))[0].type, 'error');
  assert.equal((await poll({code, token: 'bad'})).type, 'error');
  const ready = [{type: 'loaded'}, {type: 'ready', value: true}];
  await Promise.all([poll(a, ...ready), poll(b, ...ready)]);
  assert.ok(env.conflicts >= 1);
  now += 300;
  const countdown = await poll(a);
  assert.equal(countdown.phase, 'countdown');
  assert.ok(!JSON.stringify(countdown).includes(b.token));
  now += 2800;
  const start = await poll(b);
  assert.equal(start.phase, 'play');
  const pulse = {type: 'input', round: start.round, forward: 0, right: 0, yaw: 0, pitch: 0, fire: true};
  for (let seq = 1; seq <= 12; seq++) {
    now += 75;
    const host = await poll(a, {...pulse, seq});
    const peer = await poll(b);
    assert.equal(host.ack, seq);
    assert.deepEqual(peer.match, host.match);
  }
  const scored = await poll(b);
  assert.equal(scored.match.players[0].score, 1);
  now += 1500;
  const later = await poll(a);
  assert.equal(later.match.tick - scored.match.tick, 12);
  for (let n = 0; n < 7; n++) { now += 1000; await poll(a); }
  const paused = await poll(a);
  assert.equal(paused.phase, 'paused');
  assert.equal(paused.peers[1].connected, false);
  const [back] = await enter({code, token: b.token});
  assert.equal(back.restored, true);
  assert.notEqual(back.token, b.token);
  assert.equal((await poll(b)).type, 'error');
  const resume = await poll(back, {type: 'loaded'});
  assert.equal(resume.phase, 'countdown');
  assert.deepEqual(resume.match, paused.match);
  now += 3100;
  assert.equal((await poll(a)).phase, 'play');
  await poll(back, {type: 'leave'});
  assert.equal((await poll(a)).phase, 'lobby');
  await poll(a, {type: 'leave'});
  assert.equal((await enter({code}))[0].type, 'error');
});
