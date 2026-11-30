const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');
const { createApp } = require('../server');

async function createTestServer(t, db) {
  const server = createApp(db).listen(0);
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

function createDatabase({ lessons = [], orders = [] } = {}) {
  const calls = [];
  return {
    calls,
    collection(name) {
      return {
        find(query) {
          calls.push({ operation: 'find', collection: name, query });
          return {
            toArray: async () => name === 'lessons' ? lessons : orders
          };
        },
        insertOne: async document => {
          calls.push({ operation: 'insertOne', collection: name, document });
          return { insertedId: 'test-order-id' };
        },
        updateOne: async (filter, update) => {
          calls.push({ operation: 'updateOne', collection: name, filter, update });
          return { matchedCount: 1 };
        }
      };
    }
  };
}

test('GET / returns the API status message', async t => {
  const baseUrl = await createTestServer(t, createDatabase());
  const response = await fetch(baseUrl);

  assert.equal(response.status, 200);
  assert.match(await response.text(), /API is running/);
});

test('GET /lessons returns lesson documents', async t => {
  const lessons = [{ _id: 'lesson-1', subject: 'Web Development' }];
  const baseUrl = await createTestServer(t, createDatabase({ lessons }));
  const response = await fetch(`${baseUrl}/lessons`);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), lessons);
});

test('GET /search returns an empty list when no query is provided', async t => {
  const database = createDatabase();
  const baseUrl = await createTestServer(t, database);
  const response = await fetch(`${baseUrl}/search`);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), []);
  assert.equal(database.calls.length, 0);
});

test('POST /orders persists the submitted order and returns its id', async t => {
  const database = createDatabase();
  const baseUrl = await createTestServer(t, database);
  const order = {
    name: 'Postman Demo',
    phone: '07000000000',
    lessonIDs: ['lesson-1'],
    spaces: 1,
    items: [{ lessonId: 'lesson-1', spaces: 1 }]
  };
  const response = await fetch(`${baseUrl}/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(order)
  });

  assert.equal(response.status, 201);
  assert.equal((await response.json()).orderId, 'test-order-id');
  assert.deepEqual(database.calls[0].document, order);
});

test('malformed JSON receives a client error response', async t => {
  const baseUrl = await createTestServer(t, createDatabase());
  const response = await fetch(`${baseUrl}/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"name":'
  });

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'Request body must be valid JSON' });
});
