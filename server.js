require('dotenv').config();

const express = require('express');
const { MongoClient, ObjectId } = require('mongodb');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json());
app.use(cors());

// ==========================================
// 1. LOGGER MIDDLEWARE (Coursework Requirement)
// Outputs all requests to the server console
// ==========================================
app.use((req, res, next) => {
  const logMessage = `[${new Date().toISOString()}] ${req.method} request made to: ${req.url}\n`;
  console.log(logMessage.trim());
  next();
});

// ==========================================
// 2. STATIC FILE MIDDLEWARE FOR IMAGES (Coursework Requirement)
// Returns lesson images or an error message if the file does not exist
// ==========================================
app.use('/images', (req, res, next) => {
  const filePath = path.join(__dirname, 'public/images', req.path);
  fs.access(filePath, fs.constants.F_OK, (err) => {
    if (err) {
      return res.status(404).json({ error: 'Image file does not exist!' });
    }
    next();
  });
});
app.use('/images', express.static(path.join(__dirname, 'public/images')));

// ==========================================
// MONGODB ATLAS CONNECTION (Native Driver Only)
// ==========================================
const MONGO_URI = process.env.MONGO_URI;
let db;

async function startServer() {
  if (!MONGO_URI) {
    throw new Error('MONGO_URI is missing. Add it to the backend .env file.');
  }

  if (!/^mongodb(?:\+srv)?:\/\//.test(MONGO_URI)) {
    throw new Error('MONGO_URI must start with mongodb:// or mongodb+srv://.');
  }

  const client = new MongoClient(MONGO_URI);
  await client.connect();
  db = client.db('afterschool');
  console.log('Connected successfully to MongoDB Atlas');

  app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
  });
}

startServer().catch(error => {
  console.error('Database connection failed:', error.message);
  process.exitCode = 1;
});

// ==========================================
// 3. REST API ROUTES (Coursework Requirement)
// ==========================================

// Root route
app.get('/', (req, res) => {
  res.send('SkillStack Academy API is running live!');
});

// GET /lessons: Returns all lessons as JSON
app.get('/lessons', async (req, res) => {
  try {
    const lessons = await db.collection('lessons').find({}).toArray();
    res.json(lessons);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch lessons' });
  }
});

// GET /search: Searches lessons by case-insensitive text or numeric values
app.get('/search', async (req, res) => {
  try {
    const rawQuery = (req.query.q ?? '').toString().trim();
    if (!rawQuery) {
      return res.status(200).json([]);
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
    res.status(500).json({ error: 'Failed to search lessons' });
  }
});

// POST /orders: Saves a new order to the "orders" collection
app.post('/orders', async (req, res) => {
  try {
    const orderData = req.body;
    const result = await db.collection('orders').insertOne(orderData);
    res.status(201).json({ 
      message: 'Order placed successfully!', 
      orderId: result.insertedId 
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to save order' });
  }
});

// PUT /lessons/:id: Updates available spaces or attributes in a lesson
app.put('/lessons/:id', async (req, res) => {
  try {
    const lessonId = req.params.id;
    if (!ObjectId.isValid(lessonId)) {
      return res.status(400).json({ error: 'Invalid lesson ID format' });
    }

    const updateData = req.body;

    const result = await db.collection('lessons').updateOne(
      { _id: new ObjectId(lessonId) },
      { $set: updateData }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({ error: 'Lesson not found' });
    }

    res.json({ message: 'Lesson updated successfully!' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update lesson space' });
  }
});

// ==========================================
// 4. CHALLENGE ROUTE: Enrolment Count
// ==========================================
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
    res.status(500).json({ error: 'Failed to retrieve enrolment count' });
  }
});