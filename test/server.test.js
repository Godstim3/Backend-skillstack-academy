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

test('GET /search builds a literal case-insensitive search', async t => {
  const database = createDatabase();
  const baseUrl = await createTestServer(t, database);
  const response = await fetch(`${baseUrl}/search?q=Web.*`);

  assert.equal(response.status, 200);
  const query = database.calls[0].query.$or[0].subject;
  assert.equal(query.source, 'Web\\.\\*');
  assert.equal(query.flags, 'i');
});

test('GET /search rejects overlong queries without querying MongoDB', async t => {
  const database = createDatabase();
  const baseUrl = await createTestServer(t, database);
  const query = 'a'.repeat(101);
  const response = await fetch(`${baseUrl}/search?q=${query}`);

  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /100 characters/);
  assert.equal(database.calls.length, 0);
});

test('POST /orders validates and persists a normalized order', async t => {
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

test('POST /orders rejects invalid data without writing to MongoDB', async t => {
  const database = createDatabase();
  const baseUrl = await createTestServer(t, database);
  const response = await fetch(`${baseUrl}/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Invalid Name 123',
      phone: '07000000000',
      spaces: 1,
      items: [{ lessonId: 'lesson-1', spaces: 1 }]
    })
  });

  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /Name/);
  assert.equal(database.calls.length, 0);
});

test('POST /orders rejects inconsistent space totals', async t => {
  const database = createDatabase();
  const baseUrl = await createTestServer(t, database);
  const response = await fetch(`${baseUrl}/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Postman Demo',
      phone: '07000000000',
      spaces: 2,
      items: [{ lessonId: 'lesson-1', spaces: 1 }]
    })
  });

  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /spaces/);
  assert.equal(database.calls.length, 0);
});

test('PUT /lessons/:id accepts valid lesson fields', async t => {
  const database = createDatabase();
  const baseUrl = await createTestServer(t, database);
  const response = await fetch(`${baseUrl}/lessons/6b04773c353c830a4195953d`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ price: 121 })
  });

  assert.equal(response.status, 200);
  assert.deepEqual(database.calls[0].update, { $set: { price: 121 } });
});

test('PUT /lessons/:id rejects invalid fields before writing', async t => {
  const database = createDatabase();
  const baseUrl = await createTestServer(t, database);
  const response = await fetch(`${baseUrl}/lessons/6b04773c353c830a4195953d`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ _id: 'replacement-id' })
  });

  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /cannot be updated/);
  assert.equal(database.calls.length, 0);
});

test('GET /images serves an existing lesson image', async t => {
  const baseUrl = await createTestServer(t, createDatabase());
  const response = await fetch(`${baseUrl}/images/web-development.svg`);

  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /image\/svg\+xml/);
});

test('GET /images returns JSON 404 for missing and traversing paths', async t => {
  const baseUrl = await createTestServer(t, createDatabase());
  const missingResponse = await fetch(`${baseUrl}/images/missing.svg`);
  const traversalResponse = await fetch(`${baseUrl}/images/%2e%2e%2fserver.js`);

  assert.equal(missingResponse.status, 404);
  assert.deepEqual(await missingResponse.json(), { error: 'Image file does not exist!' });
  assert.equal(traversalResponse.status, 404);
  assert.deepEqual(await traversalResponse.json(), { error: 'Image file does not exist!' });
});

test('GET /enrolment counts current lesson IDs and purchased spaces', async t => {
  const lessonId = '6b04773c353c830a4195953d';
  const database = createDatabase({
    orders: [
      { items: [{ lessonId, spaces: 2 }] },
      { items: [{ lessonId, spaces: 1 }] },
      { items: [{ lessonId: 'another-lesson', spaces: 5 }] }
    ]
  });
  const baseUrl = await createTestServer(t, database);
  const response = await fetch(`${baseUrl}/enrolment/${lessonId}`);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { lessonId, enrolmentCount: 3 });
});

test('GET /enrolment supports legacy numeric IDs and ignores invalid quantities', async t => {
  const database = createDatabase({
    orders: [
      { items: [{ id: 23, quantity: 2 }] },
      { items: [{ id: '23', spaces: 3 }] },
      { items: [{ id: 23, spaces: -1 }] }
    ]
  });
  const baseUrl = await createTestServer(t, database);
  const response = await fetch(`${baseUrl}/enrolment/23`);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { lessonId: '23', enrolmentCount: 5 });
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
