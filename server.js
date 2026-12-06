require('dotenv').config();
const express = require('express');
const { runBot } = require('./bot');

const app = express();
app.use(express.json());

// Allow cross-origin requests from landing page / webhooks
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-webhook-secret');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

const PORT = Number(process.env.PORT) || 3000;
const MAX_CONCURRENT = Math.max(1, Number(process.env.MAX_CONCURRENT) || 2);
const WEBHOOK_SECRET = (process.env.WEBHOOK_SECRET || '').trim();

let activeCount = 0;
const queue = [];

function processQueue() {
  while (activeCount < MAX_CONCURRENT && queue.length > 0) {
    const job = queue.shift();
    activeCount++;
    console.log(`[QUEUE START] Active=${activeCount}/${MAX_CONCURRENT} | Queued=${queue.length}`);

    runBot(job.payload)
      .then((result) => {
        console.log(`[QUEUE DONE] Active=${activeCount - 1}/${MAX_CONCURRENT}`);
        job.resolve({ ok: true, result });
      })
      .catch((err) => {
        console.error(`[QUEUE ERROR] ${err.message}`);
        job.reject(err);
      })
      .finally(() => {
        activeCount--;
        processQueue();
      });
  }
}

function enqueueJob(payload) {
  return new Promise((resolve, reject) => {
    queue.push({ payload, resolve, reject });
    console.log(`[ENQUEUED] Active=${activeCount}/${MAX_CONCURRENT} | Queued=${queue.length}`);
    processQueue();
  });
}

function isAuthorized(req) {
  if (!WEBHOOK_SECRET) return true;
  const headerSecret = (req.headers['x-webhook-secret'] || req.headers['authorization'] || '')
    .toString()
    .replace(/^Bearer\s+/i, '')
    .trim();
  const querySecret = (req.query.secret || '').toString().trim();
  return headerSecret === WEBHOOK_SECRET || querySecret === WEBHOOK_SECRET;
}

app.get('/health', (_req, res) => {
  res.status(200).json({
    status: 'ok',
    active: activeCount,
    queued: queue.length,
    maxConcurrent: MAX_CONCURRENT
  });
});

app.post('/run-ctc', (req, res) => {
  if (!isAuthorized(req)) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }

  const body = req.body || {};
  const payload = body.client_payload || body;

  const jobPayload = {
    user_state: payload.user_state || payload.state || 'California',
    user_phone: payload.user_phone || payload.phone || '',
    zip_code: payload.zip_code || payload.zip || '',
    selected_service: payload.selected_service || payload.service || 'Medicare Advantage',
    landing_page_url: payload.landing_page_url,
    google_webhook_url: payload.google_webhook_url
  };

  console.log('[WEBHOOK RECEIVED /run-ctc]:', JSON.stringify(jobPayload));

  // Background queue mein daal kar turant 202 bhejo
  enqueueJob(jobPayload).catch((err) => {
    console.error('[BACKGROUND BOT ERROR]:', err.message);
  });

  return res.status(202).json({
    ok: true,
    queued: true,
    active: activeCount,
    pending: queue.length
  });
});

app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT} | MAX_CONCURRENT=${MAX_CONCURRENT}`);
});
