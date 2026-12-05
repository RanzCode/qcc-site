require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');

// Import routes
const adminRoutes = require('./routes/admin');
const authRoutes = require('./routes/auth');
const chatRoutes = require('./routes/chat');
const contactRoutes = require('./routes/contact');
const conversationsRoutes = require('./routes/conversations');
const knowledgeRoutes = require('./routes/knowledge');
const donationsRoutes = require('./routes/donations');
const eventLinksRoutes = require('./routes/event-links');
const eventsRoutes = require('./routes/events');
const featuredEventRoutes = require('./routes/featured-event');
const musicMediaRoutes = require('./routes/music-media');
const postsRoutes = require('./routes/posts');
const presentationsRoutes = require('./routes/presentations');
const remoteRoutes = require('./routes/remote');
const sabbathSchoolRoutes = require('./routes/sabbath-school');
const sermonsRoutes = require('./routes/sermons');
const storiesRoutes = require('./routes/stories');

// Connect to MongoDB
mongoose.connect(process.env.MONGODB_URI, {
  useNewUrlParser: true,
  useUnifiedTopology: true,
}).then(() => {
  console.log('📦 MongoDB Connected');
}).catch((err) => {
  console.error('MongoDB connection error:', err);
});

const { allowedOrigins } = require('./config/origins');

const app = express();

// Render (and any reverse proxy in front of it) sets X-Forwarded-For; trust the
// first hop so rate limits see each visitor's real IP instead of the proxy's.
app.set('trust proxy', 1);

app.use(cors({
  origin(origin, callback) {
    // Allow requests with no origin (curl, server-to-server, mobile apps)
    if (!origin || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error(`CORS blocked for origin: ${origin}`));
  },
}));
app.use(express.json());

// Serve the static church website (same origin as the API)
app.use(express.static(path.join(__dirname, '..', 'quezon central church')));

// Serve shared logo assets referenced via "../logo/..." from the website pages
app.use('/logo', express.static(path.join(__dirname, '..', 'logo')));

// Test route
app.get('/api', (req, res) => {
  res.json('🚀 API is working!');
});

// Mount routes
app.use('/api/admin', adminRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/contact', contactRoutes);
app.use('/api/conversations', conversationsRoutes);
app.use('/api/knowledge', knowledgeRoutes);
app.use('/api/donations', donationsRoutes);
app.use('/api/event-links', eventLinksRoutes);
app.use('/api/events', eventsRoutes);
app.use('/api/featured-event', featuredEventRoutes);
app.use('/api/music-media', musicMediaRoutes);
app.use('/api/posts', postsRoutes);
// Live Presentation: admin-only management, and the separate public remote API
app.use('/api/presentations', presentationsRoutes);
app.use('/api/remote', remoteRoutes);
app.use('/api/sabbath-school', sabbathSchoolRoutes);
app.use('/api/sermons', sermonsRoutes);
app.use('/api/stories', storiesRoutes);

const PORT = process.env.PORT || 3001; // for example, use 3001
app.listen(PORT, () => {
  console.log(`🚀 Server running at http://localhost:${PORT}`);
}); 