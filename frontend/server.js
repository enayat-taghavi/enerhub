const express = require('express');
const path = require('path');
const compression = require('compression');
const { createProxyMiddleware } = require('http-proxy-middleware');

// پورت، نشانی بک‌اند و پوشهٔ خروجی از متغیر محیطی خوانده می‌شوند تا چند اپ روی یک
// دستگاه کنار هم اجرا شوند؛ بدون متغیر، همان مقادیر پیشین به کار می‌رود.
const PORT = Number.parseInt(process.env.WH_FRONT_PORT || '4200', 10);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error(`WH_FRONT_PORT is not a valid port: ${process.env.WH_FRONT_PORT}`);
}
const BACKEND_URL = process.env.WH_BACKEND_URL || 'http://127.0.0.1:8000';
const DIST_DIR = path.resolve(__dirname, process.env.WH_FRONT_DIST || 'dist/warehouse-app/browser');

const app = express();

// فعال‌سازی فشرده‌سازی Gzip برای کاهش چشمگیر حجم انتقال
app.use(compression({
  filter: (req, res) => {
    if (req.headers['x-no-compression']) {
      return false;
    }
    return compression.filter(req, res);
  }
}));

// ایجاد پروکسی یکپارچه برای API و WebSocket با فیلتر دقیق مسیر
const backendProxy = createProxyMiddleware({
  target: BACKEND_URL,
  changeOrigin: true,
  ws: true, // فعال‌سازی WebSocket
  pathFilter: (pathname, req) => {
    // فقط درخواست‌هایی که با /api یا /ws یا /media شروع می‌شوند را پروکسی کن
    return pathname.startsWith('/api') || pathname.startsWith('/ws') || pathname.startsWith('/media');
  }
});

// استفاده از پروکسی به عنوان Middleware بدون بریدن مسیر (بدون mount path)
app.use(backendProxy);

// سرو کردن فایل‌های استاتیک فرانت‌اند با هدرهای بهینه کش
app.use(express.static(DIST_DIR, {
  maxAge: '1d',
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('index.html') || filePath.endsWith('ngsw.json') || filePath.endsWith('manifest.webmanifest') || filePath.endsWith('ngsw-worker.js') || filePath.endsWith('safety-worker.js')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    } else if (filePath.match(/\.[0-9a-fA-Z]{8,}\.(js|css)$/) || filePath.match(/chunk-[a-zA-Z0-9_-]+\.js$/)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
  }
}));

// ریدایرکت بقیه مسیرها به index.html (برای روتینگ انگولار)
app.use((req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(path.join(DIST_DIR, 'index.html'));
});

// گوش دادن روی تمام کارت‌های شبکه (0.0.0.0) برای دسترسی گوشی و لپ‌تاپ‌های دیگر
const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`Production server with proxy and compression running on http://0.0.0.0:${PORT}`);
});

// هندل کردن اتصال‌های WebSocket فقط برای مسیر مجاز
server.on('upgrade', (req, socket, head) => {
  if (req.url.startsWith('/ws')) {
    backendProxy.upgrade(req, socket, head);
  } else {
    socket.destroy();
  }
});

