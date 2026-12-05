// Origins allowed to call this API. Also used to decide which site a
// Live Presentation join link (and its QR code) may point at.
const defaultOrigins = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:5500',
  'http://127.0.0.1:5500',
  'http://localhost:3001',
  'http://127.0.0.1:3001',
  'https://qccqonnect.org',
  'https://www.qccqonnect.org',
];

const allowedOrigins = process.env.CORS_ORIGINS
  ? process.env.CORS_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean)
  : defaultOrigins;

module.exports = { allowedOrigins };
