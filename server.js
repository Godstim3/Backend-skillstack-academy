require('dotenv').config();

const express = require('express');
const { MongoClient, ObjectId } = require('mongodb');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

const PORT = process.env.PORT || 3000;

function normalizeOrder(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Order must be a JSON object' };
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!/^[a-zA-Z\s]{2,100}$/.test(name)) {
    return { error: 'Name must contain 2 to 100 letters and spaces' };
  }

  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  if (!/^\d{7,15}$/.test(phone)) {
    return { error: 'Phone must contain 7 to 15 digits' };
  }

  if (!Array.isArray(body.items) || body.items.length === 0) {
    return { error: 'Order must include at least one lesson item' };
  }

  const items = [];
  for (const item of body.items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { error: 'Each order item must be an object' };
    }

    const lessonId = item.lessonId ?? item.id;
    if (
      (typeof lessonId !== 'string' && !Number.isSafeInteger(lessonId)) ||
      String(lessonId).trim() === ''
    ) {
      return { error: 'Each order item must include a lesson ID' };
    }

    const spaces = Number(item.spaces ?? item.quantity ?? 1);
    if (!Number.isSafeInteger(spaces) || spaces < 1) {
      return { error: 'Each order item must include a positive whole number of spaces' };
    }
    items.push({ lessonId: String(lessonId), spaces });
  }

  const spaces = Number(body.spaces);
  const itemSpaces = items.reduce((total, item) => total + item.spaces, 0);
  if (!Number.isSafeInteger(spaces) || spaces !== itemSpaces) {
    return { error: 'Order spaces must match the total spaces in its items' };
  }

  return {
    value: {
      name,
      phone,
      lessonIDs: [...new Set(items.map(item => item.lessonId))],
      spaces,
      items
    }
  };
}

function normalizeLessonUpdate(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Lesson update must be a JSON object' };
  }

  const allowedFields = new Set([
    'subject',
    'location',
    'price',
    'space',
    'teacherFirstName',
    'teacherLastName',
    'image'
  ]);
  const fields = Object.keys(body);
  if (fields.length === 0) {
    return { error: 'Provide at least one lesson field to update' };
  }

  const update = {};
  for (const field of fields) {
    if (!allowedFields.has(field)) {
      return { error: `Field "${field}" cannot be updated` };
    }

    const value = body[field];
    if (['subject', 'location', 'teacherFirstName', 'teacherLastName', 'image'].includes(field)) {
      if (typeof value !== 'string' || value.trim() === '') {
        return { error: `${field} must be a non-empty string` };
      }
      update[field] = value.trim();
    } else if (field === 'price') {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        return { error: 'price must be a non-negative number' };
      }
      update[field] = value;
    } else if (field === 'space') {
      if (!Number.isSafeInteger(value) || value < 0) {
        return { error: 'space must be a non-negative whole number' };
      }
      update[field] = value;
    }
  }

  return { value: update };
}

function createApp(db) {
  const app = express();

  app.use((req, res, next) => {
    const logMessage = `[${new Date().toISOString()}] ${req.method} request made to: ${req.url}`;
    console.log(logMessage);
    next();
  });
  app.use(express.json());
  app.use(cors());

  app.use('/images', (req, res, next) => {
    const filename = req.path.slice(1);
    if (
      !filename ||
      filename !== path.basename(filename) ||
      filename.includes('\\')
    ) {
      return res.status(404).json({ error: 'Image file does not exist!' });
    }

    const filePath = path.join(__dirname, 'public/images', filename);
    fs.stat(filePath, (err, file) => {
      if (err || !file.isFile()) {
        return res.status(404).json({ error: 'Image file does not exist!' });
      }
      next();
    });
  });
  app.use('/images', express.static(path.join(__dirname, 'public/images')));

  app.get('/', (req, res) => {
    res.send('SkillStack Academy API is running live!');
  });

  app.get('/lessons', async (req, res) => {
    try {
      const lessons = await db.collection('lessons').find({}).toArray();
      res.json(lessons);
    } catch (error) {
      console.error('Failed to fetch lessons:', error);
      res.status(500).json({ error: 'Failed to fetch lessons' });
    }
  });

  app.get('/search', async (req, res) => {
    try {
      const rawQuery = (req.query.q ?? '').toString().trim();
      if (!rawQuery) {
        return res.status(200).json([]);
      }
      if (rawQuery.length > 100) {
        return res.status(400).json({ error: 'Search query must be 100 characters or fewer' });
      }

      const escapedQuery = rawQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escapedQuery, 'i');
      const conditions = [
        { subject: regex },
        { location: regex },
        { teacherFirstName: regex },
        { teacherLastName: regex }
      ];

      const numericValue = Number(rawQuery);
      if (!Number.isNaN(numericValue)) {
        conditions.push({ price: numericValue }, { space: numericValue });
      }

      const results = await db.collection('lessons').find({ $or: conditions }).toArray();
      res.status(200).json(results);
    } catch (error) {
      console.error('Failed to search lessons:', error);
      res.status(500).json({ error: 'Failed to search lessons' });
    }
  });

  app.post('/orders', async (req, res) => {
    const normalizedOrder = normalizeOrder(req.body);
    if (normalizedOrder.error) {
      return res.status(400).json({ error: normalizedOrder.error });
    }

    try {
      const result = await db.collection('orders').insertOne(normalizedOrder.value);
      res.status(201).json({
        message: 'Order placed successfully!',
        orderId: result.insertedId
      });
    } catch (error) {
      console.error('Failed to save order:', error);
      res.status(500).json({ error: 'Failed to save order' });
    }
  });

  app.put('/lessons/:id', async (req, res) => {
    const lessonId = req.params.id;
    if (!ObjectId.isValid(lessonId)) {
      return res.status(400).json({ error: 'Invalid lesson ID format' });
    }

    const normalizedUpdate = normalizeLessonUpdate(req.body);
    if (normalizedUpdate.error) {
      return res.status(400).json({ error: normalizedUpdate.error });
    }

    try {
      const result = await db.collection('lessons').updateOne(
        { _id: new ObjectId(lessonId) },
        { $set: normalizedUpdate.value }
      );

      if (result.matchedCount === 0) {
        return res.status(404).json({ error: 'Lesson not found' });
      }

      res.json({ message: 'Lesson updated successfully!' });
    } catch (error) {
      console.error('Failed to update lesson:', error);
      res.status(500).json({ error: 'Failed to update lesson space' });
    }
  });

  app.get('/enrolment/:lessonid', async (req, res) => {
    try {
      const lessonId = req.params.lessonid;
      const lessonIdValues = [lessonId];
      if (ObjectId.isValid(lessonId)) {
        lessonIdValues.push(new ObjectId(lessonId));
      }

      const legacyIdValues = [lessonId];
      const numericLessonId = Number(lessonId);
      if (Number.isSafeInteger(numericLessonId)) {
        legacyIdValues.push(numericLessonId);
      }

      const orders = await db.collection('orders').find({
        $or: [
          { 'items.lessonId': { $in: lessonIdValues } },
          { 'items.id': { $in: legacyIdValues } }
        ]
      }).toArray();

      let totalEnrolled = 0;
      orders.forEach(order => {
        if (Array.isArray(order.items)) {
          order.items.forEach(item => {
            const itemLessonId = item.lessonId ?? item.id;
            if (String(itemLessonId) === lessonId) {
              const spaces = Number(item.spaces ?? item.quantity ?? 1);
              if (Number.isFinite(spaces) && spaces > 0) {
                totalEnrolled += spaces;
              }
            }
          });
        }
      });

      res.json({ lessonId, enrolmentCount: totalEnrolled });
    } catch (error) {
      console.error('Failed to retrieve enrolment count:', error);
      res.status(500).json({ error: 'Failed to retrieve enrolment count' });
    }
  });

  app.use((error, req, res, next) => {
    if (error instanceof SyntaxError && error.status === 400 && 'body' in error) {
      return res.status(400).json({ error: 'Request body must be valid JSON' });
    }
    console.error('Unhandled API error:', error);
    res.status(500).json({ error: 'Unexpected server error' });
  });

  return app;
}

async function startServer() {
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    throw new Error('MONGO_URI is missing. Add it to the backend .env file.');
  }

  if (!/^mongodb(?:\+srv)?:\/\//.test(mongoUri)) {
    throw new Error('MONGO_URI must start with mongodb:// or mongodb+srv://.');
  }

  const client = new MongoClient(mongoUri);
  await client.connect();
  const db = client.db('afterschool');
  const app = createApp(db);
  const server = app.listen(PORT, () => {
    console.log(`Connected successfully to MongoDB Atlas`);
    console.log(`Server is running on port ${PORT}`);
  });

  const closeServer = async () => {
    server.close(async () => {
      await client.close();
    });
  };
  process.once('SIGINT', closeServer);
  process.once('SIGTERM', closeServer);

  return { app, server, client };
}

if (require.main === module) {
  startServer().catch(error => {
    console.error('Database connection failed:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { createApp, normalizeLessonUpdate, normalizeOrder, startServer };
