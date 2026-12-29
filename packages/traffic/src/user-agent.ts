import type { DeviceClass } from '@waggle/contracts';

// User-agent heuristics. The header is client-supplied, so the result labels traffic and never authorizes it.

function anyOf(...patterns: string[]): RegExp {
  return new RegExp(patterns.join('|'), 'i');
}

/**
 * Servers of chat and social apps that fetch a link to draw a preview card. The apps themselves open links
 * in a webview under a similar name ("Pinterest/iOS", "KAKAOTALK 10"), so each entry names the fetcher only.
 */
const UNFURLER = anyOf(
  'facebookexternalhit',
  '\\bfacebot\\b',
  'twitterbot',
  'slackbot',
  'slack-imgproxy',
  'linkedinbot',
  'discordbot',
  'telegrambot',
  '^whatsapp\\/',
  'skypeuripreview',
  'microsoftpreview',
  'pinterestbot',
  'pinterest\\/0\\.',
  'redditbot',
  'vkshare',
  'kakaotalk-scrap',
  'embedly',
  'iframely',
  '^mastodon\\/',
  'bluesky cardyb',
  'snap url preview',
);

const BOT = anyOf(
  // Any product name that ends in "bot", except Cubot, a phone brand found in ordinary Android user agents.
  '(?<!\\bcu)bot(?![a-z])',
  'spider',
  'crawl',
  'slurp',
  'scrapy',
  'ia_archiver',
  'mediapartners-google',
  'google-inspectiontool',
  'googleother',
  'apis-google',
  'bingpreview',
  'chatgpt-user',
  'meta-externalagent',
  // Browser automation and page audits
  'headless',
  'phantomjs',
  'puppeteer',
  'playwright',
  'selenium',
  'chrome-lighthouse',
  // Uptime monitors
  'pingdom',
  'statuscake',
  'site24x7',
  'datadog',
  'uptime-?kuma',
  'betteruptime',
  // HTTP libraries put their name first. Anchoring keeps short names from matching inside browser strings.
  '^(?:curl|wget|python|aiohttp|httpx|go-http-client|okhttp|java|apache-httpclient|node|undici|axios|got|ruby|faraday|guzzlehttp|php|libwww-perl|lwp|postmanruntime|insomnia|dalvik|dart|reqwest)\\b',
  'cfnetwork\\/',
);

/** In-app browsers. A person is looking at the page, so these are never bots. */
const IN_APP_BROWSER = anyOf(
  ';\\s*wv\\)', // Android System WebView
  '\\bfb(?:an|av|_iab)\\/',
  '\\binstagram\\b',
  '\\bbarcelona \\d', // Threads
  '\\blinkedinapp\\b',
  '\\bsnapchat\\b',
  'musical_ly',
  'bytedancewebview',
  '\\btiktok\\b',
  '\\btwitter for\\b',
  '\\bpinterest(?:\\/(?:ios|android)| for)\\b',
  '\\bmicromessenger\\/',
  '\\bkakaotalk[ /]',
  '\\bline\\/\\d',
  '\\bgsa\\/', // Google app
);

const BROWSER = /^mozilla\/\d.*(?:applewebkit|gecko|trident|msie )|^opera\//i;

export function isUnfurler(userAgent: string): boolean {
  return UNFURLER.test(userAgent);
}

export function isBot(userAgent: string): boolean {
  return BOT.test(userAgent);
}

export function isBrowser(userAgent: string): boolean {
  return BROWSER.test(userAgent);
}

export function deviceClassOf(userAgent: string): DeviceClass {
  if (IN_APP_BROWSER.test(userAgent) || isIosWebview(userAgent)) return 'webview';
  if (/\bipad\b/i.test(userAgent)) return 'tablet';
  const isMobile = /\bmobile\b|iphone|ipod|windows phone|opera mini|blackberry/i.test(userAgent);
  if (/\bandroid\b/i.test(userAgent)) return isMobile ? 'mobile' : 'tablet';
  if (isMobile) return 'mobile';
  return /windows nt|macintosh|\bx11\b|linux x86_64/i.test(userAgent) ? 'desktop' : 'unknown';
}

/** Every iOS browser ends in "Safari/<build>". A bare WKWebView inside an app does not. */
function isIosWebview(userAgent: string): boolean {
  return /\((?:iphone|ipad|ipod)[^)]*\) applewebkit\//i.test(userAgent) && !/\bsafari\//i.test(userAgent);
}
