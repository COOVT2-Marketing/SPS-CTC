const { chromium } = require('playwright');

const DEFAULT_LANDING_URL = (process.env.LANDING_PAGE_URL || 'https://www.smartplansavings.site/').replace(/\/$/, '');
const DEFAULT_WEBHOOK_URL =
  process.env.GOOGLE_WEBHOOK_URL ||
  'https://script.google.com/macros/s/AKfycbzxpGNvKcWE4LBOHL2POcidHmVEeKIZz8bey489lGZwNM4UiK_ZCe2GbxLPRERRO_a5/exec';

const DEFAULT_SERVERS = [
  'http://gate.decodo.com:10002',
  'http://gate.decodo.com:7000',
  'http://gate.decodo.com:10001'
];
const DEFAULT_USERNAME = 'spjcjqkpfq';
const DEFAULT_PASSWORD = 'fmd74wEhNbCr8=1gfE';

const US_STATE_MAP = {
  al: 'alabama', ak: 'alaska', az: 'arizona', ar: 'arkansas', ca: 'california',
  co: 'colorado', ct: 'connecticut', de: 'delaware', fl: 'florida', ga: 'georgia',
  hi: 'hawaii', id: 'idaho', il: 'illinois', in: 'indiana', ia: 'iowa',
  ks: 'kansas', ky: 'kentucky', la: 'louisiana', me: 'maine', md: 'maryland',
  ma: 'massachusetts', mi: 'michigan', mn: 'minnesota', ms: 'mississippi', mo: 'missouri',
  mt: 'montana', ne: 'nebraska', nv: 'nevada', nh: 'new_hampshire', nj: 'new_jersey',
  nm: 'new_mexico', ny: 'new_york', nc: 'north_carolina', nd: 'north_dakota', oh: 'ohio',
  ok: 'oklahoma', or: 'oregon', pa: 'pennsylvania', ri: 'rhode_island', sc: 'south_carolina',
  sd: 'south_dakota', tn: 'tennessee', tx: 'texas', ut: 'utah', vt: 'vermont',
  va: 'virginia', wa: 'washington', wv: 'west_virginia', wi: 'wisconsin', wy: 'wyoming',
  dc: 'district_of_columbia'
};

const getRandomInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function normalizeStateName(rawState) {
  if (!rawState) return '';
  const cleaned = String(rawState).toLowerCase().trim().replace(/^us_/, '').replace(/\s+/g, '_');
  return US_STATE_MAP[cleaned] || cleaned;
}

function buildAuthCandidates(baseUsername, state) {
  const randomSession = getRandomInt(100000, 999999);
  const fullState = normalizeStateName(state);
  const candidates = [];

  if (fullState) {
    candidates.push(`user-${baseUsername}-country-us-state-us_${fullState}-session-${randomSession}`);
  }
  candidates.push(`user-${baseUsername}-country-us-session-${randomSession}`);
  candidates.push(baseUsername);

  return [...new Set(candidates)];
}

function getCandidateServers(envServer) {
  const cleaned = String(envServer || '').trim().replace(/^["']|["']$/g, '');
  const list = [];

  if (cleaned.length > 5) {
    const normalized = /^(https?|socks5):\/\//i.test(cleaned) ? cleaned : `http://${cleaned}`;
    list.push(normalized);
  }

  for (const fallback of DEFAULT_SERVERS) {
    if (!list.includes(fallback)) {
      list.push(fallback);
    }
  }

  return list;
}

function getCandidateUrls(baseUrl) {
  const urls = [baseUrl];
  try {
    const u = new URL(baseUrl);
    if (u.hostname.startsWith('www.')) {
      const noWww = new URL(baseUrl);
      noWww.hostname = u.hostname.replace(/^www\./, '');
      urls.push(noWww.toString().replace(/\/$/, ''));
    } else {
      const withWww = new URL(baseUrl);
      withWww.hostname = `www.${u.hostname}`;
      urls.push(withWww.toString().replace(/\/$/, ''));
    }
  } catch (_) {}
  return [...new Set(urls)];
}

async function openPageWithFallback(page, candidateUrls) {
  for (const candidateUrl of candidateUrls) {
    try {
      console.log(`   Trying URL: ${candidateUrl}`);
      const response = await page.goto(candidateUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 45000
      });

      const status = response ? response.status() : 0;
      const finalUrl = page.url();
      console.log(`   HTTP Status: ${status} | Landed URL: ${finalUrl}`);

      await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});

      if (finalUrl && !finalUrl.startsWith('chrome-error://') && finalUrl !== 'about:blank' && status < 400) {
        return { ok: true, status, url: finalUrl };
      }

      if (finalUrl && !finalUrl.startsWith('chrome-error://') && finalUrl !== 'about:blank' && status >= 400) {
        console.log(`   ⚠️ Received HTTP ${status} on ${candidateUrl}`);
      }
    } catch (err) {
      console.log(`   ❌ Failed on ${candidateUrl}: ${err.message.split('\n')[0]}`);
    }
  }

  return { ok: false, status: 0, url: page.url() };
}

async function runBot(input = {}) {
  const USER_STATE = input.user_state || input.USER_STATE || process.env.USER_STATE || 'California';
  const TARGET_URL = String(input.landing_page_url || input.LANDING_PAGE_URL || DEFAULT_LANDING_URL).replace(/\/$/, '');
  const GOOGLE_WEBHOOK_URL = input.google_webhook_url || input.GOOGLE_WEBHOOK_URL || DEFAULT_WEBHOOK_URL;
  const USER_PHONE = input.user_phone || input.phone || input.USER_PHONE || '';
  const USER_ZIP = input.zip_code || input.zip || input.USER_ZIP || '';
  const SELECTED_SERVICE = input.selected_service || input.service || input.SELECTED_SERVICE || 'Medicare Advantage';

  const envServer = process.env.PROXY_SERVER || '';
  const envUser = (process.env.PROXY_USERNAME || '').trim().replace(/^["']|["']$/g, '');
  const envPass = (process.env.PROXY_PASSWORD || '').trim().replace(/^["']|["']$/g, '');

  const baseUsername = envUser.length > 0 ? envUser : DEFAULT_USERNAME;
  const basePassword = envPass.length > 0 ? envPass : DEFAULT_PASSWORD;
  const candidateServers = getCandidateServers(envServer);
  const candidateUrls = getCandidateUrls(TARGET_URL);
  const authCandidates = buildAuthCandidates(baseUsername, USER_STATE);

  let browser = null;
  let page = null;
  let loadedResult = { ok: false };

  for (const serverCandidate of candidateServers) {
    let proxyHost;
    try {
      const u = new URL(serverCandidate);
      proxyHost = `${u.protocol}//${u.host}`;
    } catch (_) {
      continue;
    }

    for (const sessionUser of authCandidates) {
      console.log(`[PROXY CONFIG]: Routing through ${proxyHost} | Session: ${sessionUser}`);

      browser = await chromium.launch({
        headless: true,
        args: [
          '--headless=new',
          '--disable-blink-features=AutomationControlled',
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
          '--no-zygote'
        ],
        proxy: {
          server: proxyHost,
          username: sessionUser,
          password: basePassword
        }
      });

      const context = await browser.newContext({
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
        viewport: { width: 393, height: 852 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
        locale: 'en-US',
        timezoneId: 'America/New_York'
      });

      page = await context.newPage();

      let got407 = false;
      page.on('response', (res) => {
        if (res.status() === 407) got407 = true;
        if (res.status() >= 400) {
          console.log(`   [HTTP ${res.status()}] ${res.url()}`);
        }
      });

      page.on('requestfailed', (req) => {
        console.log(`   [REQ FAILED] ${req.url()} -> ${req.failure()?.errorText || 'unknown'}`);
      });

      console.log(`1. Navigating to landing page with gate ${proxyHost}...`);
      loadedResult = await openPageWithFallback(page, candidateUrls);

      if (loadedResult.ok) {
        break;
      }

      if (got407) {
        console.log(`   ⚠️ Proxy returned 407 for "${sessionUser}". Trying next auth format...`);
      }

      await browser.close().catch(() => {});
      browser = null;
      page = null;
    }

    if (loadedResult.ok) {
      break;
    }

    console.log(`⚠️ Gate ${proxyHost} could not load target page cleanly. Trying next gate...`);
  }

  if (!browser || !page || !loadedResult.ok) {
    if (browser) await browser.close().catch(() => {});
    throw new Error(`All proxy gates/auth formats failed to load ${TARGET_URL}. Final URL: ${loadedResult.url || 'about:blank'}`);
  }

  const startTime = Date.now();

  try {
    await delay(3000);

    console.log("2. Simulating form fill with selected service & details...");
    const serviceInput = page.locator('select[name="service"], input[name="service"], #service').first();
    if (await serviceInput.count() > 0) {
      if (await serviceInput.evaluate(node => node.tagName === 'SELECT')) {
        await serviceInput.selectOption({ label: SELECTED_SERVICE }).catch(() => serviceInput.selectOption({ index: 1 }));
      } else {
        await serviceInput.fill(SELECTED_SERVICE);
      }
    }

    const phoneInput = page.locator('input[type="tel"], input[name="phone"], input[placeholder*="Phone"]').first();
    if (await phoneInput.count() > 0 && USER_PHONE) {
      await phoneInput.fill(USER_PHONE);
    }

    const zipInput = page.locator('input[name="zip"], input[name="postal_code"], input[placeholder*="ZIP"]').first();
    if (await zipInput.count() > 0 && USER_ZIP) {
      await zipInput.fill(USER_ZIP);
    }

    await delay(1500);

    console.log("3. Simulating realistic human scrolling (up and down reading behavior)...");
    const scrollSequence = [350, 750, 450, 1200, 900, 1600, 600];
    for (const pos of scrollSequence) {
      await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'smooth' }), pos);
      await page.mouse.move(getRandomInt(50, 300), getRandomInt(100, 500)).catch(() => {});
      const stepPause = getRandomInt(3000, 4500);
      console.log(`    Scrolled to Y:${pos} | Pausing for ${(stepPause / 1000).toFixed(1)}s...`);
      await delay(stepPause);
    }

    console.log("4. Waiting for TrustedForm / Jornaya tokens to fully load...");
    await page.waitForFunction(() => {
      const tf = document.getElementById('xxTrustedFormCertUrl')?.value || document.querySelector('input[name="xxTrustedFormCertUrl"]')?.value;
      const jn = document.getElementById('leadid_token')?.value || document.querySelector('input[name="jornaya_leadid"]')?.value;
      return Boolean(tf || jn);
    }, { timeout: 15000 }).catch(() => console.log("⚠️ Token load timeout. Proceeding anyway..."));

    const targetSessionTime = getRandomInt(35000, 40000);
    const elapsedSoFar = Date.now() - startTime;
    const remainingDelay = targetSessionTime - elapsedSoFar;
    if (remainingDelay > 0) {
      console.log(`⏱️ Maintaining session time... Waiting ${(remainingDelay / 1000).toFixed(1)}s.`);
      await delay(remainingDelay);
    }

    console.log("5. Final Action: Clicking the Click-to-Call button for the selected service...");
    const callBtn = page.locator('a[href^="tel:"], button:has-text("Call"), a:has-text("Call"), .click-to-call').first();
    if (await callBtn.count() > 0) {
      await callBtn.click({ force: true }).catch(() => {});
    } else {
      await page.mouse.click(196, 400).catch(() => {});
    }

    await delay(2000);

    console.log("6. Extracting data & triggering Google Webhook payload...");
    const extractedData = await page.evaluate(async () => {
      let publicIp = "";
      try {
        const ipRes = await fetch('https://api.ipify.org?format=json');
        const ipData = await ipRes.json();
        publicIp = ipData.ip || "";
      } catch (ipErr) {
        console.log("Failed to fetch IP:", ipErr);
      }

      const certUrl = document.getElementById('xxTrustedFormCertUrl')?.value ||
                      document.querySelector('input[name="xxTrustedFormCertUrl"]')?.value || "";

      const pingUrl = document.getElementById('xxTrustedFormPingUrl_0')?.value ||
                      document.querySelector('input[name="xxTrustedFormPingUrl"]')?.value || "";

      let rawToken = document.getElementById('xxTrustedFormToken_0')?.value || "";
      if (!rawToken && certUrl) {
        const match = certUrl.match(/([a-f0-9]{40})/i);
        rawToken = match ? match[1] : "";
      }

      return {
        publicIp,
        certUrl,
        pingUrl,
        rawToken,
        pageUrl: window.location.href,
        userAgent: navigator.userAgent
      };
    });

    const payload = {
      type: "ctc_quote",
      tab: "ctc quote",
      timestamp: new Date().toISOString(),
      callId: `CALL-${getRandomInt(10000, 99999)}`,
      phone: USER_PHONE,
      service: SELECTED_SERVICE,
      trustedFormCert: extractedData.certUrl,
      trustedFormPing: extractedData.pingUrl,
      ipAddress: extractedData.publicIp,
      pageUrl: extractedData.pageUrl,
      userAgent: extractedData.userAgent
    };

    try {
      await fetch(GOOGLE_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        redirect: 'follow'
      });

      console.log("🎯 [WEBHOOK SENT SUCCESSFULLY]:", JSON.stringify(payload));
    } catch (webhookErr) {
      console.log("❌ [WEBHOOK FAILED]:", webhookErr.toString());
    }

    await delay(2000);
    return payload;
  } finally {
    await browser.close().catch(() => {});
  }
}

if (require.main === module) {
  runBot().catch((err) => {
    console.error("Execution Error:", err.message);
    process.exit(1);
  });
}

module.exports = { runBot };
